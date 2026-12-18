#!/bin/bash
# Test the chat lookup without clicking anything. Read-only.
#
#   bash scripts/find-chat.sh "the first words you typed in a chat"
#
# Prints the chat number it finds, and the link. Compare the link with the
# chat's own (in the Claude app: the chat's ⋯ menu → Copy link).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -n "${1:-}" ] || { echo "Give the first words of a chat in quotes."; exit 1; }
node -e "
require('$ROOT/dist/main/chat-lookup.js').findChatByPrompt(process.argv[1]).then((r) => {
  console.log(r.why);
  if (r.uuid) console.log('link: https://claude.ai/chat/' + r.uuid);
});
" "$1"
