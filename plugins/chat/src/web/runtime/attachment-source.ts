// A reference-only pick uses an empty File for the tile. Keep its real size
// and grant by object identity, outside the serialized attachment.
export const pickedAttachmentSources = new WeakMap<File, { token: string; size: number }>();
