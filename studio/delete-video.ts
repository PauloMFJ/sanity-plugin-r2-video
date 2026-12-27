import type { SanityClient } from "sanity";
import { authorize, deleteObjects } from "./client";
import type { R2VideoDocument, R2VideoPluginConfig } from "./types";

/** A document still pointing at a video, and therefore blocking its delete. */
export type ReferencingDocument = {
	_id: string;
	_type: string;
	title?: string;
};

const QUERY_REFERENCES = `*[references($id)]{ _id, _type, title }`;

/** Documents that would break if the video went away. */
export const findReferencingDocuments = (client: SanityClient, id: string) => {
	return client.fetch<ReferencingDocument[]>(QUERY_REFERENCES, { id });
};

/**
 * Removes a video from Sanity and R2. The order is forced twice over.
 *
 * The document goes before the poster, because it holds the strong reference
 * that would otherwise 409. And Sanity goes before R2, because the two failure
 * modes are not symmetric - an orphaned object is invisible and costs pennies,
 * whereas a document pointing at deleted media breaks the site.
 */
export const deleteVideo = async (
	client: SanityClient,
	config: R2VideoPluginConfig,
	video: R2VideoDocument,
) => {
	// Before the document goes, or its files would be left behind
	authorize(client);

	// The draft too, in case one predates live editing
	await client
		.transaction()
		.delete(video._id)
		.delete(`drafts.${video._id}`)
		.commit();

	// Both are missing on a document the pipeline never finished writing, and
	// deleting one of those has to work - it's the only way to be rid of it
	const posterId = video.poster?.asset?._ref;
	const renditions = video.renditions ?? [];

	// A poster shared with another document stays put. That rejection is an
	// expected outcome of this sequence, not a failure of it
	if (posterId) {
		try {
			await client.delete(posterId);
		} catch (error) {
			console.info(
				`Kept poster for '${video.filename}' - still in use.`,
				error,
			);
		}
	}

	await deleteObjects(
		client,
		config,
		renditions.map((rendition) => rendition.key),
	);
};
