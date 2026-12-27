import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import type { SanityClient } from "sanity";
import { resolveConfig } from "../studio/defaults";
import {
	findReferencingDocuments,
	deleteVideo as studioDeleteVideo,
} from "../studio/delete-video";
import type { R2VideoDocument, R2VideoPluginConfig } from "../studio/types";
import {
	uploadVideo as studioUploadVideo,
	type UploadProgress,
} from "../studio/upload-video";
import { transcodeInNode } from "./transcode";

export type { R2VideoDocument, R2VideoPluginConfig, UploadProgress };

type Connection = {
	/** A Sanity client with a token that can write, such as `getCliClient()`. */
	client: SanityClient;

	/** The same config the Studio passes to `r2Video()`. */
	config: R2VideoPluginConfig;
};

export type UploadVideoRequest = Connection & {
	/** The video to upload. Its name, less the extension, names the video. */
	path: string;

	/** Media library folder id, for none if omitted. */
	folderId?: string;

	/** Off by default, as in the Studio. */
	keepAudio?: boolean;

	progressed?: (progress: UploadProgress) => void;
};

/**
 * Uploads a video from Node as the Studio does: same encoding steps, same
 * tiers, same document, and the same rollback if it fails. Needs
 * `@mediabunny/server`, which gives Node the codecs a browser has built in.
 */
export const uploadVideo = async ({
	client,
	config,
	path,
	folderId = "",
	keepAudio = false,
	progressed = () => {},
}: UploadVideoRequest): Promise<R2VideoDocument> => {
	const resolvedConfig = resolveConfig(config);

	return studioUploadVideo({
		client: client.withConfig({ apiVersion: resolvedConfig.apiVersion }),
		config: resolvedConfig,
		file: new File([await openAsBlob(path)], basename(path)),
		folderId,
		keepAudio,
		encoding: resolvedConfig.encoding,
		progressed,
		transcode: transcodeInNode,
	});
};

export type DeleteVideoRequest = Connection & {
	/** Id of the `r2Video.asset` document. */
	id: string;
};

/**
 * Deletes a video as the Studio does: its document, poster and every rendition.
 * Resolves with `false`, deleting nothing, if any document still uses it.
 */
export const deleteVideo = async ({
	client,
	config,
	id,
}: DeleteVideoRequest) => {
	// Raw, or a use in an unpublished draft goes unseen
	const rawClient = client.withConfig({
		apiVersion: resolveConfig(config).apiVersion,
		perspective: "raw",
		useCdn: false,
	});

	const references = await findReferencingDocuments(rawClient, id);
	if (references.length > 0) {
		return false;
	}

	const video = await rawClient.getDocument<R2VideoDocument>(id);
	if (video) {
		await studioDeleteVideo(rawClient, config, video);
	}

	return true;
};
