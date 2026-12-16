// The demo bundle only uses these examples. Nothing leaves the page.
const replies = new Map();
export async function sampleRequest(path) {
  const examples = [
    [
      "fedora-1",
      "Fedora",
      true,
      [
        [
          "Smooth out video playback",
          "Gallery",
          "Can you check why the video pauses when I watch it from my Mac?",
          "The player restarts the download each time you scrub. I’d start by checking whether Fedora can serve just the part of the video you asked for.",
          "Keep the original quality.",
          "I’ll keep the original file and check playback from the middle, over the same connection.",
        ],
        [
          "Bring back the project list",
          "Syl Code",
          "Where did the project list go?",
          "It’s in the left sidebar. Tap the panel icon in the top left to bring it back.",
        ],
        [
          "Make the type easier to read",
          "Notebook",
          "Try a little more space between lines.",
          "I kept the text size and increased the line spacing in the reading view.",
        ],
        [
          "Check the image cache",
          "Gallery",
          "Are the thumbnails cached?",
          "They’re saved after the first visit.",
        ],
        [
          "Clean up old build files",
          "",
          "Which files can I rebuild?",
          "The generated files are in the output directory.",
        ],
      ],
    ],
    [
      "mac",
      "MacBook",
      true,
      [
        [
          "Try a quieter sidebar",
          "Syl Code",
          "Can we move Close next to each conversation?",
          "I’d keep it on the right edge of each row, so it’s always clear which chat you’re closing.",
        ],
        [
          "Pick a cover for the album",
          "Gallery",
          "Which photo works as the cover?",
          "The lake at dusk has enough empty space for the title.",
        ],
        [
          "Draft the release notes",
          "Notebook",
          "What’s new this week?",
          "Search is faster, and returning to the chat list keeps your place.",
        ],
        ["Keyboard shortcuts", "Syl Code", "How do I find a chat?", "Press Command and K on the Mac."],
      ],
    ],
    [
      "pi",
      "Pi",
      false,
      [
        [
          "Check the overnight backup",
          "Home",
          "Did the backup finish?",
          "The last saved run completed at 02:14.",
        ],
        [
          "Set up a reading light",
          "Home",
          "Can the light dim at sunset?",
          "Yes. Use a sunset schedule with a gradual fade.",
        ],
      ],
    ],
  ];
  const url = new URL(path, "https://example.invalid");
  if (url.pathname === "/syl-phone/api/machines")
    return Response.json({
      machines: examples.map(([id, label, connected, rows]) => ({
        id,
        label,
        connected,
        chats: rows.map(([title, project], i) => ({ id: String(i), title, project })),
      })),
    });
  const row = examples.find(([id]) => id === url.searchParams.get("machine"))?.[3][
    url.searchParams.get("chat")
  ];
  if (!row) return new Response(null, { status: 404 });
  return Response.json({
    messages: [
      ...row.slice(2).map((text, i) => ({ role: i % 2 ? "assistant" : "user", text })),
      ...(replies.get(url.searchParams.get("machine") + ":" + url.searchParams.get("chat")) ?? []),
    ],
  });
}

export async function sampleConversation({ machineId, chatId }, { signal, onChange }, title, label) {
  const key = machineId + ":" + chatId;
  const initial = await sampleRequest(
    "/syl-phone/api/chat?" + new URLSearchParams({ machine: machineId, chat: chatId }),
  );
  const { messages } = await initial.json();
  signal.throwIfAborted();
  onChange({ title, messages });
  return {
    environmentId: machineId,
    async send({ id, text }) {
      signal.throwIfAborted();
      const sent = [
        { id, role: "user", text },
        {
          role: "assistant",
          text: "In a live chat, " + label + " would answer here. This preview stays on your device.",
        },
      ];
      replies.set(key, [...(replies.get(key) ?? []), ...sent]);
      messages.push(...sent);
      onChange({ title, messages });
    },
  };
}
