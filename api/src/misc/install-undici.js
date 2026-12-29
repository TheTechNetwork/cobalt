import { install } from "undici";

// dispatchers only work with the version of undici that made them, and the one
// inside of node.js is usually older. this has to be imported before any
// module that keeps a reference to fetch, Request, Response, or Headers.
install();
