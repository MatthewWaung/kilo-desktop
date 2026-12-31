// Picker bytes become a new File, which lacks Chromium's OS backing. Retain
// its grant by object identity without placing it on serialized attachments.
export const pickedAttachmentSources = new WeakMap<File, string>();
