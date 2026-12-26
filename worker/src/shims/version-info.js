// filled in by build.mjs
export const getVersion = async () => COBALT_BUILD.version;
export const getCommit = async () => COBALT_BUILD.commit;
export const getBranch = async () => COBALT_BUILD.branch;
export const getRemote = async () => COBALT_BUILD.remote;
