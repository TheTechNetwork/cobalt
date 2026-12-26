// Runs before any of cobalt's modules, because they read process.env while
// they load and Workers don't allow copying the original object.
process.env = {
    // links are made from the request's own address (see links.js),
    // but cobalt wants a valid url here
    API_URL: "https://cobalt.invalid/",
    // leave ffmpeg work to the browser
    FORCE_LOCAL_PROCESSING: "always",
    ...process.env,
};
