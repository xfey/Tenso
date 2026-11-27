const GROUP_REF_PATTERN = /^oc_[A-Za-z0-9_-]{1,128}$/u;
const GROUP_URL_PREFIX = "https://applink.feishu.cn/client/chat/open";

export function buildFeishuGroupChatUrl(conversationRef: string): string | undefined {
  // AppLink expects openChatId for Open API chat_id values (oc_…).
  return GROUP_REF_PATTERN.test(conversationRef)
    ? `${GROUP_URL_PREFIX}?openChatId=${conversationRef}`
    : undefined;
}

export function normalizeFeishuGroupChatUrl(url: string | undefined): string | undefined {
  // Running older Hosts may still return the former chatId=oc_… link.
  const match = url?.match(
    /^https:\/\/applink\.feishu\.cn\/client\/chat\/open\?(?:openChatId|chatId)=(oc_[A-Za-z0-9_-]{1,128})$/u,
  );
  return match?.[1] === undefined ? undefined : buildFeishuGroupChatUrl(match[1]);
}
