import { getSheetColumnProjection_ACU } from './ddl-utils';

export function getWorldbookBodyColumns_ACU(table: any) {
    const modes = table.exportConfig?.extraIndexColumnModes;
    return getSheetColumnProjection_ACU(table).visibleColumns.filter(column =>
        column.sourceIndex > 0 && modes?.[column.header] !== 'hidden',
    );
}
