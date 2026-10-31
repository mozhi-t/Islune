import TextAlign from '@tiptap/extension-text-align';

export const NoteTextAlign = TextAlign.extend({
  addGlobalAttributes() {
    return (this.parent?.() ?? []).map((group) => {
      const alignment = group.attributes.textAlign;
      if (!alignment) return group;
      return {
        ...group,
        attributes: {
          ...group.attributes,
          textAlign: {
            ...alignment,
            parseHTML: (element: HTMLElement) =>
              element.style.textAlign === 'justify' && element.style.textAlignLast === 'justify'
                ? 'distribute'
                : alignment.parseHTML?.(element),
            renderHTML: (attributes: Record<string, unknown>) =>
              attributes.textAlign === 'distribute'
                ? {
                    style:
                      'text-align: justify; text-align-last: justify; text-justify: inter-character',
                  }
                : (alignment.renderHTML?.(attributes) ?? {}),
          },
        },
      };
    });
  },
}).configure({
  types: ['paragraph', 'heading'],
  alignments: ['left', 'center', 'right', 'justify', 'distribute'],
});
