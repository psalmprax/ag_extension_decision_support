/** The server finds a guide by its id or a passage's id; the numbered stand-ins (src-1) are neither. */
export const isShareableGuideId = (id: string) => /^[\w:.-]{1,200}$/.test(id) && !/^src-\d+$/.test(id);
