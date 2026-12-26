// Tells cobalt that it is a cluster worker, so that it waits to be handed its
// cookies (see src/cobalt.js) instead of reading and writing a file.
export const isPrimary = false;
export const isWorker = true;
export default { isPrimary, isWorker, workers: {} };
