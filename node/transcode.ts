import { crc32, deflateSync } from "node:zlib";
import { registerMediabunnyServer } from "@mediabunny/server";
import { VideoSampleSink } from "mediabunny";
import type { transcodeVideo } from "../studio/transcode";
import { type ExtractPoster, transcode } from "../studio/transcode-file";

registerMediabunnyServer();

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

const toChunk = (type: string, data: Buffer) => {
	const body = Buffer.concat([Buffer.from(type), data]);
	const chunk = Buffer.alloc(body.length + 8);
	chunk.writeUInt32BE(data.length);
	body.copy(chunk, 4);
	chunk.writeUInt32BE(crc32(body), body.length + 4);
	return chunk;
};

/** Node has no image encoder, but a PNG is only its pixels, deflated. */
const toPng = (pixels: Buffer, width: number, height: number) => {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width);
	header.writeUInt32BE(height, 4);
	header.set([8, 6], 8); // 8 bits a channel, RGBA

	// Each row starts with its filter: 1 stores the difference from the pixel
	// to its left, which deflates far smaller than the pixels themselves
	const stride = width * 4;
	const rows = Buffer.alloc((stride + 1) * height);

	for (let y = 0; y < height; y += 1) {
		const row = y * (stride + 1);
		rows[row] = 1;

		for (let x = 0; x < stride; x += 1) {
			const left = x < 4 ? 0 : pixels[y * stride + x - 4];
			rows[row + 1 + x] = pixels[y * stride + x] - left;
		}
	}

	return Buffer.concat([
		PNG_SIGNATURE,
		toChunk("IHDR", header),
		toChunk("IDAT", deflateSync(rows)),
		toChunk("IEND", Buffer.alloc(0)),
	]);
};

/** The first frame, lossless. Optimised on delivery, as the Studio's is. */
const extractPoster: ExtractPoster = async (track) => {
	const frame = await new VideoSampleSink(track).getSample(
		await track.getFirstTimestamp(),
	);
	if (!frame) {
		throw new Error("Could not read a first frame from that video.");
	}

	const { displayWidth: width, displayHeight: height } = frame;

	// Drawn at its display size, so a phone's rotated video comes out upright
	const upright = await frame.transform({ width, height, fit: "fill" });
	const pixels = Buffer.alloc(width * height * 4);
	await upright.copyTo(pixels, { format: "RGBA" });
	upright.close();
	frame.close();

	return {
		poster: new Blob([toPng(pixels, width, height)], { type: "image/png" }),
		posterWidth: width,
		posterHeight: height,
	};
};

/** The Studio's encoding steps, run by Mediabunny's own server package. */
export const transcodeInNode: typeof transcodeVideo = (request, progressed) => {
	return transcode(request, extractPoster, progressed);
};
