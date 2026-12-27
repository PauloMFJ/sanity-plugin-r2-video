import { TrashIcon } from "@sanity/icons/Trash";
import { UploadIcon } from "@sanity/icons/Upload";
import {
	Box,
	Button,
	Card,
	Dialog,
	Flex,
	Select,
	Stack,
	TextInput,
} from "@sanity/ui";
import { useState } from "react";
import { useR2VideoClient } from "./config-context";
import type { FolderPath } from "./folders";
import { toMessage } from "./format";
import type { LibraryVideo } from "./tool-video-library";
import { DialogActions, Field, Notice } from "./ui";
import { VideoPreview } from "./video-preview";
import { VideoSummary } from "./video-summary";

type Props = {
	video: LibraryVideo;

	/**
	 * Every folder, not just the ones already holding video - the point of
	 * changing folder is often to move something somewhere new.
	 */
	folderPaths: FolderPath[];
	onChanged: () => void;
	onDelete: () => void;
	onReplace: () => void;
	onClose: () => void;
};

/** Everything the pipeline recorded about one video, including every rendition. */
export const DialogDetails = ({
	video,
	folderPaths,
	onChanged,
	onDelete,
	onReplace,
	onClose,
}: Props) => {
	const { client } = useR2VideoClient();

	const [folderId, setFolderId] = useState(
		video.folder ? video.folder._ref : "",
	);
	const [filename, setFilename] = useState(video.filename);
	const [isSaving, setIsSaving] = useState(false);
	const [isFlagged, setIsFlagged] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// A document the upload pipeline never finished writing. There is nothing to
	// play, nothing to rename that matters, and no objects behind it - the only
	// useful action is removing it
	const isBroken = video.renditions.length === 0;

	const trimmed = filename.trim();
	const savedFolderId = video.folder ? video.folder._ref : "";

	const isRenamed = trimmed.length > 0 && trimmed !== video.filename;
	const isMoved = folderId !== savedFolderId;
	const isDirty = isRenamed || isMoved;

	const reset = () => {
		setFilename(video.filename);
		setFolderId(savedFolderId);
		setIsFlagged(false);
	};

	/** Closes, unless there are edits that would go with it. */
	const attemptClose = () => {
		if (isSaving) {
			return;
		}

		if (isDirty) {
			setIsFlagged(true);
			return;
		}

		onClose();
	};

	/**
	 * Commits both fields together. They used to save independently - folder on
	 * change, name on its own button - which made one silently persist while the
	 * other sat unsaved, with no way to tell which was which.
	 */
	const save = async () => {
		if (!isDirty) {
			return;
		}

		setIsSaving(true);
		setError(null);

		const changes: Record<string, unknown> = {};
		const removals: string[] = [];

		if (isRenamed) {
			changes.filename = trimmed;
		}

		if (isMoved) {
			if (folderId) {
				changes.folder = { _type: "reference", _ref: folderId };
			} else {
				removals.push("folder");
			}
		}

		try {
			let mutation = client.patch(video._id);

			if (Object.keys(changes).length > 0) {
				mutation = mutation.set(changes);
			}

			if (removals.length > 0) {
				mutation = mutation.unset(removals);
			}

			await mutation.commit();
			setIsFlagged(false);
			onChanged();
		} catch (caught) {
			setError(toMessage(caught));
		}

		setIsSaving(false);
	};

	return (
		<Dialog
			header={video.filename || "Untitled video"}
			id="r2-video-details"
			width={1}
			onClickOutside={attemptClose}
			onClose={isSaving ? undefined : attemptClose}
			footer={
				<DialogActions
					aside={
						<>
							<Button
								disabled={isSaving || isDirty}
								icon={UploadIcon}
								mode="bleed"
								text="Replace"
								onClick={onReplace}
							/>
							<Button
								disabled={isSaving}
								icon={TrashIcon}
								mode="bleed"
								text="Delete"
								tone="critical"
								onClick={onDelete}
							/>
						</>
					}
					cancel={{
						text: isDirty ? "Discard" : "Close",
						disabled: isSaving,
						onClick: isDirty ? reset : onClose,
					}}
					confirm={
						isDirty && !isBroken
							? {
									text: isSaving ? "Saving…" : "Save changes",
									tone: "primary",
									disabled: isSaving,
									onClick: save,
								}
							: undefined
					}
				/>
			}
		>
			<Card padding={4}>
				{isBroken ? (
					<Notice tone="caution">
						This video was never finished uploading, so it has no renditions and
						nothing stored behind it. Delete it.
					</Notice>
				) : (
					<Stack gap={5}>
						<VideoPreview
							renditions={video.renditions}
							posterUrl={video.posterUrl}
						/>

						<Flex gap={3}>
							<Box flex={1}>
								<Field label="Filename">
									<TextInput
										aria-label="Filename"
										disabled={isSaving}
										value={filename}
										onChange={(event) => setFilename(event.currentTarget.value)}
										onKeyDown={(event) => {
											if (event.key === "Enter") {
												save();
											}
										}}
									/>
								</Field>
							</Box>

							<Box flex={1}>
								<Field label="Folder">
									<Select
										aria-label="Folder"
										disabled={isSaving}
										value={folderId}
										onChange={(event) => setFolderId(event.currentTarget.value)}
									>
										<option value="">No folder</option>
										{folderPaths.map((entry) => (
											<option key={entry.id} value={entry.id}>
												{entry.path}
											</option>
										))}
									</Select>
								</Field>
							</Box>
						</Flex>

						{isFlagged && (
							<Notice tone="caution">
								Unsaved changes. Save them, or discard to close.
							</Notice>
						)}

						{error && <Notice tone="critical">{error}</Notice>}

						<VideoSummary
							duration={video.duration}
							frameRate={video.frameRate}
							hasAudio={video.hasAudio}
							renditions={video.renditions}
							uploadedAt={video.uploadedAt}
						/>
					</Stack>
				)}
			</Card>
		</Dialog>
	);
};
