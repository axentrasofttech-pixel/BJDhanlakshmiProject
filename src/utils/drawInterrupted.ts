/**
 * A draw that was started but never finished, and that no device controls now (its browser crashed or
 * was closed): the batch is IN_PROGRESS with its winners saved. Any operator can resume it.
 * liveBatchId = the batch a live device controls on the live stage right now, if any.
 */
export const isInterruptedItem = (item: any, liveBatchId: string | null): boolean =>
  Boolean(item?.active_batch?.batch_id) &&
  !item?.is_completed &&
  String(item.active_batch.batch_id) !== String(liveBatchId || '');
