# LLM Wiki

A self-maintaining markdown knowledge base that an agent reads from and writes to across sessions, under pi, oh-my-pi or Claude Code.

## Language

### Vaults

**Project vault**:
The wiki that belongs to one repository, found by walking up from the working directory.
_Avoid_: local wiki, repo wiki

**Personal vault**:
The user's own wiki at `~/.llm-wiki`, shared by every project.
_Avoid_: global wiki, home wiki

### Finding knowledge

**Recall**:
Retrieving the pages most relevant to a free-form question, ranked by relevance across the project and personal vaults.
_Avoid_: search (for this meaning), lookup

**Hybrid recall**:
Recall that blends lexical scoring with semantic similarity from page embeddings, falling back to lexical alone when no embeddings or embedder are available.
_Avoid_: vector search, semantic search

**Auto-recall**:
Recall run by the host before each user prompt, injecting a few top pages into context without the agent asking.
_Avoid_: auto-injection, prompt recall

**Search**:
Finding pages by their ID or title, unranked, within one vault.
_Avoid_: recall (for this meaning), query
