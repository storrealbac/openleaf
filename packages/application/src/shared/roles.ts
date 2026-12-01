// The role a session holds in its project, which every slice that changes the project checks.
// @core/application re-exports it.
export type ProjectRole = 'editor' | 'viewer';   // viewer: the project is linked and its remote file says canEdit false
