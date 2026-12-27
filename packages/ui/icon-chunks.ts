// Lucide provides one dynamic import per glyph. Keep the icons also used by
// static imports together and batch the remaining local files for Tauri.
const glyphs = {
  test: /[/\\]lucide-react[/\\]dist[/\\]esm[/\\]icons[/\\]/,
  includeDependenciesRecursively: false,
};

export const iconChunks = {
  groups: [
    { ...glyphs, name: 'icons-shared', minShareCount: 2 },
    { ...glyphs, name: 'icons', maxSize: 128 * 1024 },
  ],
};
