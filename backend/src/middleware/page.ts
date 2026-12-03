export class Page {
  rows: unknown[];
  meta: object;
  constructor(rows: unknown[], meta: object) {
    this.rows = rows;
    this.meta = meta;
  }
}
