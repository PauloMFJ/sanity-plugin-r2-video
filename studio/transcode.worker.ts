/// <reference lib="webworker" />

import { CanvasSink } from "mediabunny";
import {
	type ExtractPoster,
	type TranscodeRequest,
	type TranscodeResult,
	transcode,
} from "./transcode-file";

/** What the worker sends back, one message at a time. */
export type TranscodeMessage =
	| { type: "progress"; progress: number; label: string }
	| ({ type: "result" } & TranscodeResult)
	| { type: "error"; message: string };

const post = (message: TranscodeMessage, transfer: Transferable[] = []) => {
	self.postMessage(message, transfer);
};

/** The first frame, as a full-quality JPEG. Optimised on delivery. */
const extractPoster: ExtractPoster = async (track) => {
	const frame = await new CanvasSink(track).getCanvas(0);
	if (!frame) {
		throw new Error("Could not read a first frame from that video.");
	}

	const { canvas } = frame;
	if (!(canvas instanceof OffscreenCanvas)) {
		throw new Error("Expected an OffscreenCanvas while running in a worker.");
	}

	return {
		poster: await canvas.convertToBlob({ type: "image/jpeg", quality: 1 }),
		posterWidth: canvas.width,
		posterHeight: canvas.height,
	};
};

self.addEventListener("message", (event: MessageEvent<TranscodeRequest>) => {
	transcode(event.data, extractPoster, (progress, label) => {
		post({ type: "progress", progress, label });
	})
		.then((result) => {
			post(
				{ type: "result", ...result },
				result.renditions.map((rendition) => rendition.data),
			);
		})
		.catch((error: unknown) => {
			post({
				type: "error",
				message: error instanceof Error ? error.message : String(error),
			});
		});
});
