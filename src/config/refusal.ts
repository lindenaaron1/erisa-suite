/** A refusal in words written for the person. The server answers it with its status code and shows the words as they are. */
export class Refusal extends Error {
  constructor(message: string, readonly statusCode: 400 | 403 | 404 | 409 | 413 | 422 | 503 = 400) { super(message); this.name = 'Refusal'; }
}
