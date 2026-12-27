import type { SanityClient } from "sanity";
import { resolveRenditionPath } from "../storage";
import { authorize, deleteObjects, uploadObject } from "./client";
import type { ResolvedR2VideoConfig } from "./defaults";
import { resolvePosterFolder } from "./folders";
import { discardReplaced, swapVideo, type VideoFields } from "./replace-video";
import { transcodeVideo } from "./transcode";
import type { TranscodeOptions } from "./transcode-file";
import type { R2VideoDocument, R2VideoRendition } from "./types";

export type UploadStage = "encoding" | "storing" | "saving";

export type UploadProgress = {
	stage: UploadStage;
	progress: number;
	label: string;
};

export type UploadRequest = {
	client: SanityClient;
	config: ResolvedR2VideoConfig;
	file: File;

	/** Media library folder id, or empty for none. */
	folderId: string;
	keepAudio: boolean;

	/** Encoding settings for this upload, defaulting to the plugin's config. */
	encoding: TranscodeOptions;

	/** An existing video to swap this upload into, instead of creating one. */
	replacing?: R2VideoDocument;
	progressed: (progress: UploadProgress) => void;

	/** What encodes the file. Defaults to the Studio's Web Worker. */
	transcode?: typeof transcodeVideo;
};

/**
 * A filename without its extension. The container is an implementation detail
 * - a source may arrive as .mov and leave as .mp4 - so the name shouldn't claim
 * one. Leaves an extensionless name alone.
 */
const dropExtension = (name: string) => name.replace(/\.[^./\\]+$/, "");

/**
 * Alphabet for upload ids. 32 characters, so a random byte masked to 5 bits
 * maps to one with no modulo bias - and no `i`, `l`, `o` or `u`, which keeps a
 * key readable aloud and unmistakable in a bucket listing.
 */
const ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const ID_LENGTH = 12;

/**
 * A short id for one upload's objects.
 *
 * Twelve characters of this alphabet is 32^12 - around 1.2 x 10^18 values, so
 * even a library of a million videos has a collision chance under 1 in 10^6.
 * A full UUID is three times the length for headroom nothing here needs.
 */
const createId = () => {
	const bytes = crypto.getRandomValues(new Uint8Array(ID_LENGTH));
	return Array.from(bytes, (byte) => ID_ALPHABET[byte & 31]).join("");
};

/** What an interrupted upload has already written, so it can be undone. */
type Written = {
	posterId: string | null;
	keys: string[];
};

/**
 * Removes what a failed upload got as far as creating.
 *
 * Never throws. Whatever broke the upload - usually the network - is likely to
 * break these deletes too, and "upload failed, and so did the cleanup" buries
 * the message that actually matters. Anything left behind is unreferenced, so
 * the orphan sweep can collect it later.
 */
const rollback = async (
	client: SanityClient,
	config: ResolvedR2VideoConfig,
	written: Written,
) => {
	try {
		await deleteObjects(client, config, written.keys);
	} catch (error) {
		console.warn("Could not remove stored renditions after a failure.", error);
	}

	if (!written.posterId) {
		return;
	}

	try {
		await client.delete(written.posterId);
	} catch (error) {
		console.warn("Could not remove the poster after a failure.", error);
	}
};

/**
 * Encodes a source into the full ladder, stores every rendition in R2, puts the
 * poster through Sanity's own image pipeline, and writes the document that ties
 * them together. Resolves with the created video.
 *
 * The document is written last on purpose, so a failure can never leave a video
 * in the library pointing at files that aren't there. Everything created before
 * that point is rolled back if any step throws.
 */
export const uploadVideo = async ({
	client,
	config,
	file,
	folderId,
	keepAudio,
	encoding,
	replacing,
	progressed,
	transcode = transcodeVideo,
}: UploadRequest): Promise<R2VideoDocument> => {
	const name = dropExtension(file.name);

	// Before encoding, which can take minutes
	authorize(client);

	const encoded = await transcode(
		{ file, keepAudio, options: encoding },
		(progress, label) => progressed({ stage: "encoding", progress, label }),
	);

	// Tracked from here on, because from here on there is something to undo
	const written: Written = { posterId: null, keys: [] };
	let saved: R2VideoDocument;

	try {
		progressed({ stage: "storing", progress: 0, label: "poster" });

		// "image/jpeg" from the Studio, "image/png" from Node
		const [, posterExtension] = encoded.poster.type.split("/");
		const poster = await client.assets.upload("image", encoded.poster, {
			filename: `${name}.${posterExtension}`,
		});

		written.posterId = poster._id;

		// File the poster in the media library so it doesn't sit loose among real
		// images. `opt.media.folder` is where sanity-plugin-media looks
		const posterFolderId = await resolvePosterFolder(
			client,
			config.folders.type,
			config.folders.poster,
		);

		await client
			.patch(poster._id)
			.set({
				"opt.media.folder": {
					_type: "reference",
					_ref: posterFolderId,
					_weak: true,
				},
			})
			.commit();

		const id = createId();
		const keys = encoded.renditions.map((rendition) => {
			return resolveRenditionPath(id, rendition.height);
		});

		// Recorded before any request, not after - one that times out may still
		// have stored its object, and an untracked key is unreachable
		written.keys.push(...keys);

		let storedCount = 0;

		// Settled rather than raced, so rollback can't run while a request is
		// still in flight and about to store an object it would miss
		const results = await Promise.allSettled(
			encoded.renditions.map(async (rendition, index) => {
				const stored = await uploadObject(
					client,
					config,
					keys[index],
					rendition.data,
				);

				storedCount += 1;
				progressed({
					stage: "storing",
					progress: storedCount / encoded.renditions.length,
					label: `${rendition.height}p`,
				});

				return {
					// One rendition per height, so the height is already the unique
					// key Sanity needs on an array item
					_key: String(rendition.height),
					width: rendition.width,
					height: rendition.height,
					key: stored.key,
					size: stored.size,
				};
			}),
		);

		const renditions: R2VideoRendition[] = [];

		for (const result of results) {
			if (result.status === "rejected") {
				throw result.reason;
			}

			renditions.push(result.value);
		}

		progressed({ stage: "saving", progress: 1, label: name });

		const fields: VideoFields = {
			poster: {
				_type: "image",
				asset: { _type: "reference", _ref: poster._id },
			},
			duration: encoded.duration,
			frameRate: encoded.frameRate,
			hasAudio: encoded.hasAudio,
			renditions,
			uploadedAt: new Date().toISOString(),
		};

		saved = replacing
			? await swapVideo(client, replacing, fields)
			: await client.create<Omit<R2VideoDocument, "_id">>({
					_type: "r2Video.asset",
					filename: name,
					...(folderId && {
						folder: { _type: "reference", _ref: folderId },
					}),
					...fields,
				});
	} catch (error) {
		await rollback(client, config, written);
		throw error;
	}

	// Outside the try: the swap has already happened, so a failed cleanup must
	// not roll back the new video
	if (replacing) {
		await discardReplaced(client, config, replacing);
	}

	return saved;
};
