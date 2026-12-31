/** A folder as the x-opencode-directory header takes it: a header holds no character above U+00FF, so such a path goes escaped. */
export const folderHeader = (directory: string) => (/^[\x20-\x7e]*$/.test(directory) ? directory : encodeURIComponent(directory))
