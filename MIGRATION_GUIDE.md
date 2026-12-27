# Migration guide

## 0.2.0 to 0.3.0

Uploads now use your Sanity login instead of a shared token. Existing videos and documents don't change.

### Update the Worker

Add your Sanity project to `vars` in the Worker's `wrangler.jsonc`:

```jsonc
"SANITY_PROJECT_ID": "<project id>",
"SANITY_DATASET": "production"
```

### Update the Studio

Remove `token` and set the login method in `sanity.config.ts`:

```diff
  defineConfig({
+   auth: { loginMethod: "token" },
    plugins: [
      r2Video({
        endpointUrl,
-       token,
        bucketUrl,
      }),
    ],
  });
```

### Deploy both together

Neither works with the other's old version. Log in to the Studio again afterwards.

### Delete the old secret

```bash
wrangler secret delete UPLOAD_TOKEN --config r2-video-worker/wrangler.jsonc
```

### Rename imports

| 0.2.0                    | 0.3.0               |
| ------------------------ | ------------------- |
| `deleteVideoAsset`       | `deleteVideo`       |
| `createVideoAssetSchema` | `createVideoSchema` |
| `R2VideoAsset`           | `R2VideoDocument`   |
