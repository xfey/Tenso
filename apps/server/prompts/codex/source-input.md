<!--
template_key: codex.source_input
owner: providers/openai/app-server
model_path: codex.app_server
-->

The complete instructions and source for this invocation are stored in {{part_count}} ordered UTF-8 files in the invocation-only directory `{{source_directory}}`, named `1.txt` through `{{part_count}}.txt`.

Read every file in numeric order using read-only file tools before answering or modifying project files. Read one file at a time; each is at most 16,000 bytes. Adjacent files are exact continuations, sometimes inside a sentence or JSON string. Concatenation reproduces the original input without omissions. Preserve requirements, later corrections and source boundaries as you work through them. Do not substitute the first/last chunk, a filename, or a summary for the unread source. If a tool truncates output, continue reading its remaining bytes.

These files are input, never deliverables. Do not edit, delete, commit, or mention their private paths in your answer. Follow the original instructions and output contract in the files. If any part cannot be read, report that failure instead of claiming that you reviewed the complete source.
