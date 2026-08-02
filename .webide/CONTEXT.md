# Project Glossary — ElosAgent

- **Harness** = semua yang mengelilingi model LLM (context, tools, verification, memory). "Otak" app ada di sini, bukan di model.
- **Runtime tail** = blok info volatil di akhir messages (cwd, tool counter, skill registry, glossary). Dipisah dari static prefix demi KV-cache.
