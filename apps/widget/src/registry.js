export function widgetRegistry() {
    const entries = new Map();
    return {
        add(key, instance) {
            if (entries.has(key) || entries.size >= 4) return false;
            entries.set(key, instance);
            return true;
        },
        layout() {
            const lanes = { left: 0, right: 0 };
            for (const entry of entries.values()) entry.offset(lanes[entry.position()]++);
        },
        activate(instance) { for (const entry of entries.values()) if (entry !== instance) entry.close(); },
    };
}
