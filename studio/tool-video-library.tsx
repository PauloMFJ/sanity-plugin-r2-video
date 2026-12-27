import { SearchIcon } from "@sanity/icons/Search";
import { SyncIcon } from "@sanity/icons/Sync";
import { UploadIcon } from "@sanity/icons/Upload";
import {
	Box,
	Button,
	Card,
	Flex,
	Grid,
	Stack,
	Text,
	TextInput,
} from "@sanity/ui";
import { Suspense, startTransition, use, useState } from "react";
import { useR2VideoClient } from "./config-context";
import { DialogDelete } from "./dialog-delete";
import { DialogDetails } from "./dialog-details";
import { DialogOrphans } from "./dialog-orphans";
import { DialogUpload } from "./dialog-upload";
import { DropToUpload, useFileDrop } from "./file-drop";
import { FolderSidebar } from "./folder-sidebar";
import { fetchFolders, type MediaFolder, resolveFolderPaths } from "./folders";
import { toMessage } from "./format";
import { LibraryFilters, passesFilters, toggleFilter } from "./library-filters";
import { SelectionBar } from "./selection-bar";
import type { R2VideoDocument } from "./types";
import { Loading, Notice } from "./ui";
import { VideoCard } from "./video-card";

/**
 * Every field the upload pipeline writes is coalesced, because a document it
 * never finished - Sanity's own create button made these, before the reference
 * field disabled it - has none of them, and one of those in the dataset used to
 * take the whole tool down. Showing it as an empty card is what makes it
 * deletable.
 *
 * `poster` and `uploadedAt` are left alone: both already read as optional
 * everywhere they're used.
 */
const QUERY_VIDEOS = `*[_type == "r2Video.asset" && !(_id in path("drafts.**"))] | order(uploadedAt desc){
	_id,
	_type,
	"filename": coalesce(filename, ""),
	folder,
	poster,
	"duration": coalesce(duration, 0),
	frameRate,
	"hasAudio": coalesce(hasAudio, false),
	"renditions": coalesce(renditions, []),
	uploadedAt,
	"isUsed": defined(*[references(^._id)][0]._id),
	"posterUrl": poster.asset->url,
	"folderName": folder->name
}`;

export type LibraryVideo = R2VideoDocument & {
	isUsed: boolean;
	posterUrl?: string;
	folderName?: string;
};

const matches = (video: LibraryVideo, search: string) => {
	if (!search) {
		return true;
	}

	const term = search.toLowerCase();
	const folderName = video.folderName ?? "";

	return (
		video.filename.toLowerCase().includes(term) ||
		folderName.toLowerCase().includes(term)
	);
};

/** Adds an entry to a list, or removes it if it's already there. */
const toggle = (list: string[], entry: string) => {
	return list.includes(entry)
		? list.filter((existing) => existing !== entry)
		: [...list, entry];
};

/** What the library shows, still loading. */
type Library = {
	videos: Promise<LibraryVideo[]>;
	folders: Promise<MediaFolder[]>;
};

type Props = {
	library: Library;
	onReload: () => void;
};

export const ToolVideoLibrary = () => {
	const { config, client } = useR2VideoClient();

	const load = (): Library => ({
		videos: client.fetch<LibraryVideo[]>(QUERY_VIDEOS),
		folders: fetchFolders(client, config.folders.type),
	});

	const [library, setLibrary] = useState(load);

	/**
	 * Shows the new library once it has all arrived. If it fails, the current one
	 * stays up, as replacing it with an error would stop an upload still running.
	 */
	const reload = async () => {
		const next = load();

		try {
			await Promise.all([next.videos, next.folders]);
			startTransition(() => setLibrary(next));
		} catch (error) {
			console.warn("Could not refresh the video library.", error);
		}
	};

	return (
		<Suspense
			fallback={
				<Box padding={5}>
					<Loading>Loading library…</Loading>
				</Box>
			}
		>
			<VideoLibrary library={library} onReload={reload} />
		</Suspense>
	);
};

const VideoLibrary = ({ library, onReload }: Props) => {
	const { client } = useR2VideoClient();
	const videos = use(library.videos);
	const folders = use(library.folders);

	const [search, setSearch] = useState("");
	const [folderId, setFolderId] = useState("");
	const [isUploadOpen, setIsUploadOpen] = useState(false);
	const [isOrphansOpen, setIsOrphansOpen] = useState(false);
	const [droppedFiles, setDroppedFiles] = useState<File[]>([]);
	const [detailingId, setDetailingId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<LibraryVideo[] | null>(null);
	const [replacing, setReplacing] = useState<LibraryVideo | null>(null);
	const [filterKeys, setFilterKeys] = useState<string[]>([]);
	const [selectedIds, setSelectedIds] = useState<string[]>([]);
	const [isMoving, setIsMoving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Videos per folder, so the sidebar can show counts the way the media
	// library does
	const counts = new Map<string, number>();

	for (const video of videos) {
		if (video.folder) {
			const id = video.folder._ref;
			counts.set(id, (counts.get(id) ?? 0) + 1);
		}
	}

	// Every folder, as a selection is often moved somewhere new
	const allPaths = resolveFolderPaths(folders);

	// Only folders that actually hold video - the image library's full tree
	// would bury the handful that matter here
	const paths = allPaths.filter((entry) => counts.has(entry.id));

	// Looked up each render, so a save that reloads the library reaches it
	const detailing = videos.find((video) => video._id === detailingId) ?? null;

	// Disabled while the upload dialog is open - that dialog owns drops from
	// then on, and a surface underneath must not also react to them
	const { isDragging, isRejected, dropProps } = useFileDrop({
		isEnabled: !isUploadOpen,
		onDrop: (files) => {
			// Staged, not started - the dialog opens so folder and audio can be
			// set before minutes of encoding begin
			setDroppedFiles(files);
			setIsUploadOpen(true);
		},
	});

	const closeUpload = () => {
		setIsUploadOpen(false);
		setDroppedFiles([]);
		onReload();
	};

	const visible = videos.filter((video) => {
		const inFolder =
			!folderId || (video.folder && video.folder._ref === folderId);
		return (
			matches(video, search) && inFolder && passesFilters(video, filterKeys)
		);
	});

	const selected = visible.filter((video) => selectedIds.includes(video._id));

	/** Files the selection into a folder, or out of one when given no id. */
	const moveSelected = async (targetId: string) => {
		setIsMoving(true);
		setError(null);

		let transaction = client.transaction();

		for (const video of selected) {
			transaction = targetId
				? transaction.patch(video._id, (patch) =>
						patch.set({ folder: { _type: "reference", _ref: targetId } }),
					)
				: transaction.patch(video._id, (patch) => patch.unset(["folder"]));
		}

		try {
			await transaction.commit();
			setSelectedIds([]);
			onReload();
		} catch (caught) {
			setError(toMessage(caught));
		}

		setIsMoving(false);
	};

	return (
		<Flex
			style={{ position: "relative", height: "100%", minHeight: "100%" }}
			{...dropProps}
		>
			<FolderSidebar
				counts={counts}
				folders={paths}
				selectedId={folderId}
				total={videos.length}
				onSelect={setFolderId}
			/>

			<Box flex={1} style={{ overflowY: "auto" }}>
				<Box padding={4}>
					<Stack gap={4}>
						<Flex align="center" gap={3}>
							<Box flex={1}>
								<TextInput
									icon={SearchIcon}
									placeholder="Search videos"
									value={search}
									onChange={(event) => setSearch(event.currentTarget.value)}
								/>
							</Box>

							<LibraryFilters
								activeKeys={filterKeys}
								onToggle={(key) => setFilterKeys(toggleFilter(filterKeys, key))}
							/>

							<Button
								icon={SyncIcon}
								mode="ghost"
								text="Sync"
								onClick={() => setIsOrphansOpen(true)}
							/>

							<Button
								icon={UploadIcon}
								text="Upload"
								tone="primary"
								onClick={() => setIsUploadOpen(true)}
							/>
						</Flex>

						{selected.length > 0 && (
							<SelectionBar
								count={selected.length}
								folderPaths={allPaths}
								isMoving={isMoving}
								onClear={() => setSelectedIds([])}
								onDelete={() => setDeleting(selected)}
								onMove={moveSelected}
							/>
						)}

						{error && <Notice tone="critical">{error}</Notice>}

						{visible.length === 0 && (
							<Card padding={5} radius={2} tone="transparent">
								<Text align="center" muted size={1}>
									{search || folderId || filterKeys.length > 0
										? "No videos match."
										: "No videos here yet."}
								</Text>
							</Card>
						)}

						<Grid gridTemplateColumns={[1, 2, 3, 4]} gap={3}>
							{visible.map((video) => (
								<VideoCard
									key={video._id}
									video={video}
									isInFolderView={Boolean(folderId)}
									isSelected={selectedIds.includes(video._id)}
									onOpen={() => setDetailingId(video._id)}
									onToggle={() =>
										setSelectedIds((current) => toggle(current, video._id))
									}
								/>
							))}
						</Grid>
					</Stack>
				</Box>
			</Box>

			{isDragging && <DropToUpload isRejected={isRejected} />}

			{isUploadOpen && (
				<DialogUpload
					folderId={folderId}
					folders={library.folders}
					initialFiles={droppedFiles}
					onClose={closeUpload}
					onUploaded={onReload}
				/>
			)}

			{isOrphansOpen && (
				<DialogOrphans
					onCleaned={onReload}
					onClose={() => setIsOrphansOpen(false)}
				/>
			)}

			{detailing && (
				<DialogDetails
					video={detailing}
					folderPaths={allPaths}
					onChanged={onReload}
					onDelete={() => {
						// Hand off rather than stacking dialogs - the delete needs the
						// whole surface for its usage list
						setDeleting([detailing]);
						setDetailingId(null);
					}}
					onReplace={() => {
						setReplacing(detailing);
						setDetailingId(null);
					}}
					onClose={() => setDetailingId(null)}
				/>
			)}

			{replacing && (
				<DialogUpload
					folderId={replacing.folder?._ref ?? ""}
					folders={library.folders}
					replacing={replacing}
					onClose={() => {
						setReplacing(null);
						onReload();
					}}
					onUploaded={onReload}
				/>
			)}

			{deleting && (
				<DialogDelete
					videos={deleting}
					onClose={() => setDeleting(null)}
					onDeleted={() => {
						setDeleting(null);
						onReload();
					}}
				/>
			)}
		</Flex>
	);
};
