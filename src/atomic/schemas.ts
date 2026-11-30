// Focus schemas from pondersource/data-modules at 37f12156 (MIT).
// The standalone build uses the same schemas from its vendored data modules.
const schema = 'https://schema.org/';
const ical = 'http://www.w3.org/2002/12/cal/ical#';

interface SchemaModel {
    getAttribute(name: string): unknown;
    setAttribute(name: string, value: unknown): void;
}
const containerFields = {
    name: { type: 'string', rdfProperty: 'rdfs:label' },
    description: { type: 'string', rdfProperty: 'rdfs:comment' },
    resourceUrls: { type: 'array', rdfProperty: 'ldp:contains', items: 'key' },
    createdAt: { type: 'date', rdfProperty: 'purl:created' },
    updatedAt: { type: 'date', rdfProperty: 'purl:modified' },
} as const;

/** Plain schema definitions keep the owning format independent of a UI framework. */
export const focusSchemas = {
    task: {
        rdfsClasses: ['Action', 'ical:Vtodo'] as string[],
        rdfContexts: { default: schema, ical },
        history: true,
        tombstone: false,
        fields: {
            name: { type: 'string', required: true, alias: '_summary' },
            description: 'string',
            status: { type: 'key', rdfProperty: 'actionStatus' },
            priority: { type: 'number', rdfProperty: 'ical:priority' },
            dueDate: { type: 'date', rdfProperty: 'ical:due' },
            completedAt: { type: 'date', rdfProperty: 'ical:completed' },
            _summary: { type: 'string', rdfProperty: 'ical:summary' },
        },
        hooks: {
            afterInitialize(this: SchemaModel): void {
                if (this.getAttribute('name') !== null) return;
                this.setAttribute('name', this.getAttribute('description'));
            },
            beforeSave(this: SchemaModel): void {
                const status = this.getAttribute('completedAt') ? 'CompletedActionStatus' : 'PotentialActionStatus';
                this.setAttribute('status', schema + status);
            },
        },
    },
    legacyTask: {
        rdfsClass: 'lifecycle:Task',
        rdfContexts: {
            lifecycle: 'http://purl.org/vocab/lifecycle/schema#',
            cal: ical,
            purl: 'http://purl.org/dc/terms/',
        },
        history: true,
        tombstone: false,
        defaultResourceHash: '',
        fields: {
            name: { type: 'string', rdfProperty: 'rdfs:label', required: true },
            description: { type: 'string', rdfProperty: 'rdfs:comment' },
            priority: { type: 'number', rdfProperty: 'cal:priority' },
            dueDate: { type: 'date', rdfProperty: 'cal:due' },
            completedAt: { type: 'date', rdfProperty: 'cal:completed' },
            legacyCreatedAt: { type: 'date', rdfProperty: 'purl:created', alias: 'createdAt' },
            legacyUpdatedAt: { type: 'date', rdfProperty: 'purl:modified', alias: 'updatedAt' },
        },
    },
    list: { fields: containerFields, history: true, timestamps: true },
    workspace: {
        rdfContexts: { tasks: schema },
        fields: { color: { type: 'string', rdfProperty: 'schema:color' }, ...containerFields },
    },
} as const;
