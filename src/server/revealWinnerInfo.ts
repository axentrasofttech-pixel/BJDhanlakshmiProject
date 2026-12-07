/**
 * Extra info for the single-winner prize video reveal (PrizeVideoReveal): the winner's own
 * Diamond / Platinum / Gold / Silver names and the location where the winning coupon was issued.
 *
 * From the winner's draw-time snapshot (winners.zsm_id / rsm_id / asm_id / bsm_id / location_id); when a
 * snapshot id is empty, the shop's current mapping is used (retailer -> Silver -> Gold -> Platinum ->
 * Diamond, retailer.location_id). Names are exactly as stored in hierarchy_users (full_name, else name;
 * only trimmed), the same source as the draw's scope line ("Gold (Vaibhav chavan)"). Adds, in place:
 *   reveal_diamond_name, reveal_platinum_name, reveal_gold_name, reveal_silver_name, reveal_location_name
 * Winner objects are matched by winner id, else by coupon id (+ batch id when known).
 * Never throws: on any error the winners are left as they are.
 */
const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const personName = (full: unknown, name: unknown) => clean(full) || clean(name);

export async function attachRevealInfo(pool: any, ...items: unknown[]): Promise<void> {
  try {
    const objs: any[] = [];
    const add = (v: any) => { if (v && typeof v === 'object' && (v.id || v.coupon_id || v.couponId)) objs.push(v); };
    for (const it of items) (Array.isArray(it) ? it : [it]).forEach(add);
    if (!objs.length) return;
    const ids = [...new Set(objs.map((o) => Number(o.winner_id || o.id)).filter((n) => Number.isInteger(n) && n > 0))];
    const coupons = [...new Set(objs.map((o) => String(o.coupon_id || o.couponId || '')).filter(Boolean))];
    const where: string[] = [];
    const params: any[] = [];
    if (ids.length) { where.push(`w.id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
    if (coupons.length) { where.push(`w.coupon_id IN (${coupons.map(() => '?').join(',')})`); params.push(...coupons); }
    const [rows]: any = await pool.query(
      `SELECT w.id, w.coupon_id, w.batch_id,
              hz.name AS z_name, hz.full_name AS z_full, fz.name AS cz_name, fz.full_name AS cz_full,
              hr.name AS r_name, hr.full_name AS r_full, ha.name AS a_name, ha.full_name AS a_full, hb.name AS b_name, hb.full_name AS b_full,
              fr.name AS cr_name, fr.full_name AS cr_full, fa.name AS ca_name, fa.full_name AS ca_full, fb.name AS cb_name, fb.full_name AS cb_full,
              NULLIF(TRIM(loc.location_name), '') AS location_name
         FROM winners w
         JOIN retailers r ON r.id = w.retailer_id
         LEFT JOIN hierarchy_users hb ON hb.id = w.bsm_id
         LEFT JOIN hierarchy_users ha ON ha.id = w.asm_id
         LEFT JOIN hierarchy_users hr ON hr.id = w.rsm_id
         LEFT JOIN hierarchy_users hz ON hz.id = w.zsm_id
         LEFT JOIN hierarchy_users fb ON fb.id = r.bsm_id
         LEFT JOIN hierarchy_users fa ON fa.id = fb.parent_id
         LEFT JOIN hierarchy_users fr ON fr.id = fa.parent_id
         LEFT JOIN hierarchy_users fz ON fz.id = fr.parent_id
         LEFT JOIN locations loc ON loc.id = COALESCE(w.location_id, r.location_id)
        WHERE ${where.join(' OR ')}`,
      params
    );
    const byId = new Map<number, any>();
    const byCoupon = new Map<string, any[]>();
    for (const r of rows || []) {
      byId.set(Number(r.id), r);
      const k = String(r.coupon_id || '');
      byCoupon.set(k, [...(byCoupon.get(k) || []), r]);
    }
    for (const o of objs) {
      const id = Number(o.winner_id || o.id);
      let r = Number.isInteger(id) && id > 0 ? byId.get(id) : undefined;
      // `id` may not be a winner id (e.g. a client object): confirm by coupon when both are present
      const coupon = String(o.coupon_id || o.couponId || '');
      if (r && coupon && String(r.coupon_id) !== coupon) r = undefined;
      if (!r && coupon) {
        const list = byCoupon.get(coupon) || [];
        r = list.find((x) => o.batch_id && x.batch_id === o.batch_id) || list[list.length - 1];
      }
      if (!r) continue;
      o.reveal_diamond_name = personName(r.z_full, r.z_name) || personName(r.cz_full, r.cz_name) || '';
      o.reveal_platinum_name = personName(r.r_full, r.r_name) || personName(r.cr_full, r.cr_name) || '';
      o.reveal_gold_name = personName(r.a_full, r.a_name) || personName(r.ca_full, r.ca_name) || '';
      o.reveal_silver_name = personName(r.b_full, r.b_name) || personName(r.cb_full, r.cb_name) || '';
      o.reveal_location_name = r.location_name || '';
    }
  } catch (err: any) {
    console.error('[reveal info] lookup failed:', err?.message || err);
  }
}
