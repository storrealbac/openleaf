// A module that reads the environment itself, as the spelling and templates features read the
// build's environment until the configuration was read in one place.
export const SOURCE = import.meta.env['VITE_SOURCE_REPOSITORY_URL'];
export const { BASE_URL } = import.meta.env;
export const PORT = process.env['PORT'];
export const HOST = globalThis.process.env.HOST;
