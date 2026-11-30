import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';

function addBackgroundColorAttribute() {
  return {
    backgroundColor: {
      default: null as string | null,
      parseHTML: (element: HTMLElement) =>
        element.getAttribute('data-bg-color') || element.style.backgroundColor || null,
      renderHTML: (attributes: Record<string, unknown>) => {
        const bg = attributes.backgroundColor as string | null | undefined;
        if (!bg) return {};
        return {
          'data-bg-color': bg,
          style: `background-color: ${bg};`,
        };
      },
    },
  };
}

export const CustomTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...addBackgroundColorAttribute(),
    };
  },
});

export const CustomTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...addBackgroundColorAttribute(),
    };
  },
});
