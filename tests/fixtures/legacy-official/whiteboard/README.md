# Whiteboard

Bundled trusted plugin `official.whiteboard`, namespace `whiteboard`. Uses Excalidraw with local fonts, Chinese UI, light/dark themes and native undo/redo. Scene changes enter a debounced, serialized save queue, and Core creates history snapshots in the same transaction as each board update. Global route/close flushing uses the shared autosave registry.

Canvas images are persisted through Core attachment APIs; scene JSON stores attachment references. Self-contained Excalidraw JSON, SVG and PNG export use native file dialogs. Imports validate the Excalidraw scene through its official loader. Notes/tasks/fragments are inserted as authorized Resource API references, with canvas links back to the source.

Saves submit the version of the opened scene. A concurrent update stops saving with `VERSION_CONFLICT`; new query results never silently replace the canvas or advance its save token. Conflicted edits are kept in local SQLite settings as a draft with attachment references, recovered on re-entry, and can be exported or saved as a separate board. A comparison dialog renders local and latest scenes side by side; opening the latest version first saves dirty content as a copy.
