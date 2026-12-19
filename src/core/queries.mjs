import { evaluateFreshness } from './freshness.mjs';

export function listDocsWithFreshness(store, params = {}, { projectRoot = null } = {}) {
  const res = store.doc_list(params);
  if (res && res.ok === true) {
    const rawItems = Array.isArray(res.items) ? res.items : [];
    const items = rawItems.map((item) => {
      const { anchors, ...rest } = item;
      return {
        ...rest,
        polarity: item.polarity ?? null,
        freshness_status: evaluateFreshness(anchors, { root: projectRoot }).status,
      };
    });
    return { ...res, items };
  }
  return res;
}

export function readDocWithFreshness(store, { key, version } = {}, { projectRoot = null } = {}) {
  const res = store.doc_read(version === undefined ? { key } : { key, version });
  if (res && res.ok === true) {
    const freshness = evaluateFreshness(res.doc?.anchors, { root: projectRoot });
    return { ...res, freshness };
  }
  return res;
}
