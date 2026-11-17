/** A request body that is already exact JSON text (numbers kept as validated tokens). Not exported from the package. */
export class JsonText {
  constructor(readonly text: string) { Object.freeze(this); }
}
/** A serialized multipart batch envelope. Only the batch engine builds one; the boundary selects the outer Content-Type. */
export class MimeText {
  constructor(readonly text: string, readonly boundary: string) { Object.freeze(this); }
}
