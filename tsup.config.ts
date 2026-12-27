import { defineConfig } from "tsup";

export default defineConfig({
	// `studio/transcode.worker` is its own entry so it lands beside
	// `studio/index.js` in `dist` - that's what `new URL("./transcode.worker.js",
	// import.meta.url)` resolves against at runtime.
	entry: {
		"studio/index": "studio/index.ts",
		"studio/transcode.worker": "studio/transcode.worker.ts",
		"node/index": "node/index.ts",
		storage: "storage.ts",
	},
	format: ["esm"],
	// Shared chunks land in `dist` itself, which would break that same URL
	splitting: false,
	dts: { compilerOptions: { types: ["node", "react", "react-dom"] } },
	clean: true,
	treeshake: true,
	target: "es2022",
});
