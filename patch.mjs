function invalidInput() {
  return { ok: false, code: 'INVALID_INPUT' };
}

export function patchDocument(store, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return invalidInput();
  }
  if (typeof args.key !== 'string' || args.key.length === 0) {
    return invalidInput();
  }
  if (!Number.isSafeInteger(args.expected_version) || args.expected_version < 1) {
    return invalidInput();
  }

  const read = store.doc_read({ key: args.key });
  if (!read || read.ok !== true || !read.doc || typeof read.doc !== 'object') {
    return read && typeof read === 'object' ? read : invalidInput();
  }
  const doc = read.doc;
  if (doc.version !== args.expected_version) {
    return { ok: false, code: 'VERSION_CONFLICT', current_version: doc.version };
  }

  if (typeof args.old_text !== 'string' || args.old_text.length === 0) {
    return invalidInput();
  }
  if (typeof args.new_text !== 'string') {
    return invalidInput();
  }
  if (typeof doc.body !== 'string') {
    return invalidInput();
  }

  let first = -1;
  let count = 0;
  for (let from = 0; ; from = first + 1) {
    const index = doc.body.indexOf(args.old_text, from);
    if (index === -1) break;
    if (first === -1) {
      first = index;
      count = 1;
    } else {
      count += 1;
      break;
    }
  }
  if (count === 0) {
    return { ok: false, code: 'NO_MATCH' };
  }
  if (count > 1) {
    return { ok: false, code: 'AMBIGUOUS_MATCH' };
  }

  const body =
    doc.body.slice(0, first) + args.new_text + doc.body.slice(first + args.old_text.length);
  return store.doc_save({
    key: args.key,
    title: doc.title,
    body,
    source: args.source === undefined ? doc.source : args.source,
    expected_version: args.expected_version,
    kind: doc.kind,
    scopes: doc.scopes,
  });
}
