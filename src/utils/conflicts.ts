import { PropertyOperation } from 'soukai-solid';
import type { Operation, SolidModel } from 'soukai-solid';

export interface ReplacedEdits {
    model: SolidModel;
    values: Record<string, unknown>;
}

/** What was replaced since the person was last told, by the address of the model. */
export const replacedEdits = new Map<string, ReplacedEdits>();

function lastEdit(model: SolidModel, operations: Operation[], property: string): PropertyOperation | undefined {
    return operations
        .filter((operation): operation is PropertyOperation => {
            return operation instanceof PropertyOperation && operation.property === property;
        })
        .filter((operation) => !operation.isInception(model))
        .sort((a, b) => a.date.getTime() - b.date.getTime())
        .pop();
}

/**
 * Focus merges the history of both versions, and the last edit of a field wins. This finds the fields where an
 * edit from this device, which the other version does not have, makes way for a later one.
 */
export function findReplacedEdits(model: SolidModel, incoming: Operation[], fields: string[]): Record<string, unknown> {
    const known = new Set(model.operations.map((operation) => operation.url));
    const received = new Set(incoming.map((operation) => operation.url));
    const values: Record<string, unknown> = {};

    for (const field of fields) {
        const property = model.static().requireFieldRdfProperty(field);
        const mine = lastEdit(model, model.operations, property);
        const theirs = lastEdit(model, incoming, property);

        if (!mine || !theirs || received.has(mine.url) || known.has(theirs.url) || theirs.date <= mine.date) {
            continue;
        }

        values[field] = model.getAttribute(field) ?? null;
    }

    return values;
}

/** Leaves out what both devices changed to the same value. */
function withoutSameValues(model: SolidModel, values: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(values).filter(([field, value]) => {
            const current = model.getAttribute(field) ?? null;

            // Two devices never complete a task in the same millisecond.
            return field === 'completedAt' ? !current !== !value : String(current) !== String(value);
        }),
    );
}

/** Call this when the model has the merged values. */
export function rememberReplacedEdits(model: SolidModel, replaced: Record<string, unknown>): void {
    const values = withoutSameValues(model, replaced);

    if (Object.keys(values).length > 0) replacedEdits.set(model.url, { model, values });
}
