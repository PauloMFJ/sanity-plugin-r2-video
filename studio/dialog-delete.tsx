import { Card, Dialog, Stack, Text } from "@sanity/ui";
import { useEffect, useState } from "react";
import { useR2VideoClient } from "./config-context";
import {
	deleteVideo,
	findReferencingDocuments,
	type ReferencingDocument,
} from "./delete-video";
import { formatSize, pluralize, toMessage, totalSize } from "./format";
import type { R2VideoDocument } from "./types";
import { DialogActions, Loading, Notice } from "./ui";

/** One video that can't go, and what still points at it. */
type Blocked = {
	video: R2VideoDocument;
	documents: ReferencingDocument[];
};

type Props = {
	videos: R2VideoDocument[];
	onDeleted: () => void;
	onClose: () => void;
};

/**
 * Confirms a delete that crosses two systems and can't be undone, so it shows
 * exactly what goes: every rendition, the bytes they add up to, and any
 * document that would break - which blocks the delete outright.
 */
export const DialogDelete = ({ videos, onDeleted, onClose }: Props) => {
	const { config, client } = useR2VideoClient();

	const [blocked, setBlocked] = useState<Blocked[] | null>(null);
	const [isDeleting, setIsDeleting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		Promise.all(
			videos.map(async (video) => ({
				video,
				documents: await findReferencingDocuments(client, video._id),
			})),
		)
			.then((checked) => {
				setBlocked(checked.filter((entry) => entry.documents.length > 0));
			})
			.catch(() => {
				setError("Could not check which documents use these videos.");
			});
	}, [client, videos]);

	const confirmed = async () => {
		setIsDeleting(true);
		setError(null);

		try {
			// One at a time: each delete is four ordered steps across Sanity and
			// R2, and a failure part-way should stop the rest
			for (const video of videos) {
				await deleteVideo(client, config, video);
			}

			onDeleted();
		} catch (caught) {
			setError(toMessage(caught));
			setIsDeleting(false);
		}
	};

	const isBlocked = blocked !== null && blocked.length > 0;
	const renditions = videos.flatMap((video) => video.renditions);
	const isOne = videos.length === 1;

	return (
		<Dialog
			header={isOne ? "Delete video" : `Delete ${videos.length} videos`}
			id="r2-video-delete"
			width={1}
			onClose={isDeleting ? undefined : onClose}
			footer={
				<DialogActions
					cancel={{ text: "Cancel", disabled: isDeleting, onClick: onClose }}
					confirm={{
						text: isDeleting ? "Deleting…" : "Delete",
						tone: "critical",
						disabled: isDeleting || isBlocked || blocked === null,
						onClick: confirmed,
					}}
				/>
			}
		>
			<Card padding={4}>
				<Stack gap={4}>
					<Text size={1}>
						{isOne ? videos[0].filename : pluralize(videos.length, "video")} -{" "}
						{pluralize(renditions.length, "rendition")},{" "}
						{formatSize(totalSize(renditions))}, plus{" "}
						{isOne ? "its poster" : "their posters"}.
					</Text>

					{blocked === null && !error && (
						<Loading>Checking where they're used…</Loading>
					)}

					{isBlocked && (
						<Notice title="Still in use" tone="caution">
							<Stack gap={3}>
								<Text muted size={1}>
									Remove {isOne ? "it" : "these"} from these documents first:
								</Text>

								{blocked.map((entry) => (
									<Text key={entry.video._id} muted size={1}>
										{!isOne && `${entry.video.filename}: `}
										{entry.documents
											.map((document) => document.title || document._id)
											.join(", ")}
									</Text>
								))}
							</Stack>
						</Notice>
					)}

					{blocked !== null && blocked.length === 0 && (
						<Text muted size={1}>
							Nothing references {isOne ? "it" : "them"}. This can't be undone.
						</Text>
					)}

					{error && <Notice tone="critical">{error}</Notice>}
				</Stack>
			</Card>
		</Dialog>
	);
};
