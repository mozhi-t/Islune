import Superscript from '@tiptap/extension-superscript';
import Subscript from '@tiptap/extension-subscript';

// HTML tags preserve these marks in Markdown without adding ambiguous delimiters.
export const NoteSuperscript = Superscript.extend({
  excludes: 'subscript',
  renderMarkdown: (node, helpers) => `<sup>${helpers.renderChildren(node)}</sup>`,
});

export const NoteSubscript = Subscript.extend({
  excludes: 'superscript',
  renderMarkdown: (node, helpers) => `<sub>${helpers.renderChildren(node)}</sub>`,
});
