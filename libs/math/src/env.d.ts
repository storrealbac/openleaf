// Vite's asset imports, for this package's own type check (vite/client declares the same, and the
// app includes vite/client; this package does not depend on vite).
declare module '*?url&no-inline' {
  const url: string;
  // eslint-disable-next-line no-restricted-syntax -- a Vite asset module's URL is its default export
  export default url;
}
declare module '*?raw' {
  const text: string;
  // eslint-disable-next-line no-restricted-syntax -- a Vite raw module's text is its default export
  export default text;
}
