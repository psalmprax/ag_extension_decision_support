/** Why a share cannot go into a chat; its status code is the answer the route gives. */
export class ShareError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}
