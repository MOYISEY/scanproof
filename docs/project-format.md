# ScanProof portable project, version 1

The `.scanproof` file is a local, unencrypted binary container. It preserves the original image bytes, including embedded image metadata. It is not a PDF or an upload format. No compression, archive extraction, external URLs or third-party dependencies are used.

| Byte range | Contents |
| --- | --- |
| 0–11 | ASCII signature `SCANPROOF/1\n` (the last byte is LF) |
| 12–15 | Unsigned 32-bit big-endian UTF-8 metadata length |
| 16 onward | Exactly that many metadata bytes, then original images in metadata page order |

The creation timestamp is informational and is not restored or trusted. The JSON object has `format: "scanproof-project"`, `version: 1`, a creation timestamp, `selected` page UUID (or null), `tasks`, and `pages`. A task contains UUID `id` and `label`. A page contains UUID `id`, `name`, byte `size`, MIME `type`, decoded `width`/`height`, original SHA-256 `hash`, clockwise `rotation`, and `taskIds`. Image byte offsets are implicit cumulative sizes. No preview images, pixel heuristics, PDF, undo history, ready download URL or human confirmation is stored.

Limits remain aligned with the app: 20 pages, 100 tasks, 160 UTF-16 code units per task label, 255 per filename, 10 MiB per original, 50 MiB originals total, 24 megapixels per decoded image, and rotations 0/90/180/270. Metadata is bounded to 256 KiB. The file maximum is 50 MiB + 256 KiB + 16 bytes. A zero-page checklist is valid; the UI does not export a completely empty workspace.

Reading checks the signature/version, bounded header length, fatal UTF-8 decoding, JSON shape, unique UUIDs, existing references, size/pixel limits and exact total file length. It rejects truncated/trailing data before decoding images. Each original is sliced from the file, decoded through the existing image pipeline, and compared with its expected SHA-256, MIME and decoded dimensions. Previews and heuristics are regenerated. The current draft validator checks the complete prepared result once more.

SHA-256 checks image corruption, not the identity of an author. Metadata is validated structurally; the container is not cryptographically signed. Treat imported labels and filenames as untrusted text. The UI uses `textContent` in the project preview and the app's existing escaping when rendering the restored workspace.

The format module produces/validates data and never writes IndexedDB. The controls module owns the temporary operation and staged result. Only explicit confirmation invokes the app's replacement callback. Cancel is checked between asynchronous operations/pages; a single in-progress browser read/decode is allowed to finish before teardown. On rejection or cancellation the current draft is not replaced. The existing save queue and unsaved-content guard handle confirmed replacements, including quota/denied-storage sessions.

The IndexedDB v1 draft schema is unchanged. A quarantined draft remains quarantined until the user explicitly clears it; importing a portable project does not silently remove that preserved record. Exporting a portable file never claims that the browser completed a durable download or that unsaved content was committed to IndexedDB.

Only committed draft content is exported. Unsubmitted form text is not part of the draft model: reading/cancelling a project preserves it, while explicit replacement clears the previous form buffer.
