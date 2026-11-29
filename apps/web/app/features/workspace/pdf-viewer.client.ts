// PDF.js, in the browser only. React Router replaces a `.client` module with an
// empty one in the server build (prerendering, dev rendering), where PDF.js
// would be evaluated in Node and print "Please use the `legacy` build". The
// PDF pane renders only in the editor, which is never rendered on the server.
export { PdfViewer } from '@lib/pdf-viewer';
