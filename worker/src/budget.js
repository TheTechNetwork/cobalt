import { DurableObject } from "cloudflare:workers";

// Counts the day's work in one place, so that neither a bug nor a stolen key
// can go past the daily limits in wrangler.jsonc.
export class Budget extends DurableObject {
    take(kind, limit) {
        const day = new Date().toISOString().slice(0, 10);
        const stored = this.ctx.storage.kv.get("used");
        const used = stored?.day === day ? stored : { day };

        const count = used[kind] ?? 0;
        if (count >= limit) return false;

        this.ctx.storage.kv.put("used", { ...used, [kind]: count + 1 });
        return true;
    }
}

export async function withinBudget(env, kind) {
    const limit = Number(env[`${kind}_PER_DAY`]);

    try {
        if (!(limit > 0)) throw new Error(`${kind}_PER_DAY is not set`);
        return await env.BUDGET.getByName("daily").take(kind, limit);
    } catch (error) {
        // no counting, no work
        console.error(error);
        return false;
    }
}
