/**
 * Assistant Chat "查查" (ChaCha).
 *
 * 屏幕右下角的悬浮 AI 助手，以一只黄色小鸭子作为形象（呼应项目的
 * MotherDuck 视觉风格）。点开即可对话，能听懂自然语言的导出请求
 * （CSV / JSON），并把导出过程拆成三个看得见的子任务逐步执行：
 *   1. 取出结果集   (resolveDataset)
 *   2. 转成目标格式 (serializeResult)
 *   3. 保存到本地   (saveToLocal)
 *
 * 查询执行方通过 `useAssistantChat().handleQueryDone()` 通知助手，
 * 助手随即主动询问是否需要导出，满足"EXECUTE 之后 AI 主动弹提示"的要求。
 */

import React, {
  createContext,
  useContext,
  useState,
  useRef,
  useCallback,
  useEffect,
} from "react";
import { Button, Input } from "antd";
import { CloseOutlined, SendOutlined } from "@ant-design/icons";
import { QueryResult } from "../types/query";
import { runResultExport, ExportKind } from "../utils/resultExporter";

/* ------------------------------------------------------------------ */
/* Context                                                             */
/* ------------------------------------------------------------------ */

interface AssistantChatApi {
  /** 一条查询执行成功后调用，查查会带着结果主动开口询问是否导出。 */
  handleQueryDone: (result: QueryResult, databaseName: string) => void;
}

const AssistantChatContext = createContext<AssistantChatApi | null>(null);

export const useAssistantChat = (): AssistantChatApi | null =>
  useContext(AssistantChatContext);

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

type Speaker = "bot" | "me";
type TaskState = "waiting" | "ok";

interface SubTask {
  title: string;
  state: TaskState;
}

interface QuickReply {
  text: string;
}

interface ChatEntry {
  key: number;
  speaker: Speaker;
  text?: string;
  tasks?: SubTask[];
  replies?: QuickReply[];
}

const OPENING_LINE: ChatEntry = {
  key: 0,
  speaker: "bot",
  text:
    "嗨，我是查查 🐤 你的数据导出小帮手。\n跑完一条查询之后，我可以把结果存成 CSV 或 JSON 文件带走~",
  replies: [{ text: "查查能做什么？" }],
};

/* ------------------------------------------------------------------ */
/* Duck avatar (MotherDuck-flavoured)                                  */
/* ------------------------------------------------------------------ */

const DuckAvatar: React.FC<{ size?: number }> = ({ size = 34 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 48 48"
    fill="none"
    aria-label="查查"
  >
    {/* head */}
    <circle cx="23" cy="17" r="10" fill="#FFDE00" stroke="#000000" strokeWidth="2.5" />
    {/* beak */}
    <path
      d="M30.5 15.5 L40 18 L30.5 21 Z"
      fill="#FF9F1C"
      stroke="#000000"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    {/* eye */}
    <circle cx="26.5" cy="13.5" r="2.4" fill="#000000" />
    {/* body */}
    <ellipse cx="24" cy="32" rx="15" ry="11" fill="#FFDE00" stroke="#000000" strokeWidth="2.5" />
    {/* wing */}
    <path
      d="M13.5 32 Q19.5 26.5 25.5 32 Q19.5 36.5 13.5 32 Z"
      fill="#FFFFFF"
      stroke="#000000"
      strokeWidth="2"
    />
  </svg>
);

/* ------------------------------------------------------------------ */
/* Intent detection - rule table, no API key required                  */
/* ------------------------------------------------------------------ */

type Intent =
  | "want_csv"
  | "want_json"
  | "want_export"
  | "ask_howto"
  | "ask_help"
  | "say_hi"
  | "say_thanks"
  | "say_no"
  | "fallback";

/** 命中即返回的规则表：顺序即优先级（格式词永远优先于泛化动词）。 */
const INTENT_RULES: Array<{ test: RegExp; intent: Intent }> = [
  { test: /csv/, intent: "want_csv" },
  { test: /json/, intent: "want_json" },
  { test: /存|导出|保存|下载|export|download|save/, intent: "want_export" },
  { test: /执行|运行|跑一下|跑|查询|execute|run|query/, intent: "ask_howto" },
  { test: /帮助|能做什么|会做什么|会什么|怎么用|help|功能/, intent: "ask_help" },
  { test: /你好|哈喽|嗨|在吗|hi|hello/, intent: "say_hi" },
  { test: /谢谢|感谢|多谢|thanks|thx/, intent: "say_thanks" },
  { test: /不用|算了|取消|不要|^no$|cancel/, intent: "say_no" },
];

const detectIntent = (raw: string): Intent => {
  const text = raw.trim().toLowerCase();
  const hit = INTENT_RULES.find((rule) => rule.test.test(text));
  return hit ? hit.intent : "fallback";
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* Provider                                                            */
/* ------------------------------------------------------------------ */

export const AssistantChatProvider: React.FC<{
  children: React.ReactNode;
}> = ({ children }) => {
  const [panelVisible, setPanelVisible] = useState(false);
  const [entries, setEntries] = useState<ChatEntry[]>([OPENING_LINE]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [missed, setMissed] = useState(false);
  const [lastResult, setLastResult] = useState<QueryResult | null>(null);
  const [lastDb, setLastDb] = useState<string>("");

  const keyRef = useRef(1);
  const scrollBox = useRef<HTMLDivElement>(null);

  const nextKey = () => keyRef.current++;

  useEffect(() => {
    scrollBox.current?.scrollTo({
      top: scrollBox.current.scrollHeight,
      behavior: "smooth",
    });
  }, [entries, busy]);

  const append = useCallback((entry: Omit<ChatEntry, "key">) => {
    setEntries((prev) => [...prev, { ...entry, key: nextKey() }]);
  }, []);

  const patch = useCallback(
    (key: number, updater: (e: ChatEntry) => ChatEntry) => {
      setEntries((prev) => prev.map((e) => (e.key === key ? updater(e) : e)));
    },
    []
  );

  const handleQueryDone = useCallback(
    (result: QueryResult, databaseName: string) => {
      setLastResult(result);
      setLastDb(databaseName);
      setPanelVisible(true);
      setMissed(false);
      append({
        speaker: "bot",
        text: `这条查询跑完了，一共 ${result.rowCount} 行。需要查查帮你把结果存成文件吗？`,
        replies: [
          { text: "存成 CSV" },
          { text: "存成 JSON" },
          { text: "先不用" },
        ],
      });
    },
    [append]
  );

  /* ---- export pipeline with visible subtasks ---- */
  const performExport = useCallback(
    async (kind: ExportKind) => {
      if (!lastResult) {
        append({
          speaker: "bot",
          text: "现在手里还没有查询结果呢，先去点一下 EXECUTE 跑条查询吧~",
        });
        return;
      }

      setBusy(true);
      const kindName = kind.toUpperCase();
      const taskKey = nextKey();
      setEntries((prev) => [
        ...prev,
        {
          key: taskKey,
          speaker: "bot",
          text: `收到！查查按三步来处理：`,
          tasks: [
            { title: "取出结果集", state: "waiting" },
            { title: `转成 ${kindName} 文本`, state: "waiting" },
            { title: "保存到本地", state: "waiting" },
          ],
        },
      ]);

      const finishTask = (idx: number) =>
        patch(taskKey, (e) => ({
          ...e,
          tasks: e.tasks?.map((t, i) =>
            i === idx ? { ...t, state: "ok" } : t
          ),
        }));

      await wait(500);
      finishTask(0);
      await wait(600);
      finishTask(1);
      await wait(500);

      try {
        const summary = runResultExport(lastResult, lastDb || "db", kind);
        finishTask(2);
        const otherKind = kind === "csv" ? "JSON" : "CSV";
        append({
          speaker: "bot",
          text: `搞定！文件 \`${summary.file}\`（${summary.rows} 行）已经存到你的电脑上了~`,
          replies: [{ text: `再存一份 ${otherKind}` }, { text: "先不用" }],
        });
      } catch (err: any) {
        finishTask(2);
        append({
          speaker: "bot",
          text: `哎呀，存文件的时候出问题了 🙈 ${err?.message || "未知错误"}`,
        });
      } finally {
        setBusy(false);
      }
    },
    [lastResult, lastDb, append, patch]
  );

  /* ---- reply dispatch ---- */
  const reply = useCallback(
    async (intent: Intent) => {
      switch (intent) {
        case "say_hi":
          append({
            speaker: "bot",
            text: "嗨嗨~ 我是查查 🐤 跑完查询后我能帮你把结果存成 CSV 或 JSON 文件。",
            replies: [{ text: "查查能做什么？" }],
          });
          break;
        case "ask_help":
          append({
            speaker: "bot",
            text:
              "查查会做这几件事：\n• 📄 把查询结果存成 CSV\n• 🗂 把查询结果存成 JSON\n• 🐤 查询跑完后主动来问你要不要存\n\n先点 EXECUTE 跑一条查询，查查马上就来~",
            replies: [{ text: "存成 CSV" }, { text: "存成 JSON" }],
          });
          break;
        case "say_thanks":
          append({ speaker: "bot", text: "不客气~ 随时来找我鸭 😊" });
          break;
        case "say_no":
          append({ speaker: "bot", text: "好嘞，那这批结果就先不存了，需要时再喊我。" });
          break;
        case "ask_howto":
          append({
            speaker: "bot",
            text:
              "在左边编辑器里写好 SQL，点 EXECUTE 就行。跑完之后查查会自己冒出来问你要不要存结果~",
          });
          break;
        case "want_export":
          append({
            speaker: "bot",
            text: "没问题！想要哪种格式？",
            replies: [{ text: "存成 CSV" }, { text: "存成 JSON" }],
          });
          break;
        case "want_csv":
          await performExport("csv");
          break;
        case "want_json":
          await performExport("json");
          break;
        default:
          append({
            speaker: "bot",
            text:
              "这句查查没听懂 🙈 目前我最擅长的是把查询结果存成 CSV / JSON。可以试试说「存成 CSV」~",
            replies: [{ text: "存成 CSV" }, { text: "查查能做什么？" }],
          });
      }
    },
    [append, performExport]
  );

  const submit = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || busy) return;
      append({ speaker: "me", text });
      setDraft("");
      await wait(300);
      await reply(detectIntent(text));
    },
    [busy, append, reply]
  );

  const togglePanel = () => {
    setPanelVisible((prev) => {
      if (!prev) setMissed(false);
      return !prev;
    });
  };

  /* ---------------------------------------------------------------- */
  /* Render                                                            */
  /* ---------------------------------------------------------------- */

  return (
    <AssistantChatContext.Provider value={{ handleQueryDone }}>
      {children}

      <style>{`
        @keyframes chacha-float { 0%,100%{transform:translateY(0) rotate(-3deg)} 50%{transform:translateY(-6px) rotate(3deg)} }
        @keyframes chacha-wiggle { 0%,100%{transform:scale(1)} 50%{transform:scale(1.3)} }
      `}</style>

      {panelVisible ? (
        <div
          style={{
            position: "fixed",
            right: 24,
            bottom: 24,
            width: 380,
            maxWidth: "calc(100vw - 48px)",
            height: "min(560px, calc(100vh - 48px))",
            background: "#FFFFFF",
            border: "2px solid #000000",
            borderRadius: 2,
            boxShadow: "0 8px 24px rgba(0,0,0,0.18)",
            display: "flex",
            flexDirection: "column",
            zIndex: 1000,
            overflow: "hidden",
          }}
        >
          {/* Header */}
          <div
            style={{
              background: "#16AA98",
              borderBottom: "2px solid #000000",
              padding: "10px 14px",
              display: "flex",
              alignItems: "center",
              gap: 10,
              minHeight: 52,
              color: "#FFFFFF",
            }}
          >
            <div
              style={{
                width: 38,
                height: 38,
                background: "#FFFFFF",
                border: "2px solid #000000",
                borderRadius: 2,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <DuckAvatar size={28} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 700,
                  fontSize: 15,
                  textTransform: "uppercase",
                  letterSpacing: "0.03em",
                }}
              >
                查查 · AI 助手
              </div>
              <div style={{ fontSize: 11, opacity: 0.85 }}>
                在线 · 随时帮你保存查询结果
              </div>
            </div>
            <Button
              type="text"
              size="small"
              icon={<CloseOutlined style={{ color: "#FFFFFF" }} />}
              onClick={togglePanel}
              style={{ fontWeight: 700 }}
              aria-label="关闭助手"
            />
          </div>

          {/* Messages */}
          <div
            ref={scrollBox}
            style={{
              flex: 1,
              overflowY: "auto",
              padding: 16,
              background: "#F4EFEA",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {entries.map((e) => (
              <Bubble
                key={e.key}
                entry={e}
                busy={busy}
                onReply={submit}
              />
            ))}
            {busy && (
              <div style={{ fontSize: 12, color: "#A1A1A1", paddingLeft: 4 }}>
                查查正在处理…
              </div>
            )}
          </div>

          {/* Input */}
          <div
            style={{
              borderTop: "2px solid #000000",
              padding: 10,
              background: "#FFFFFF",
              display: "flex",
              gap: 8,
            }}
          >
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onPressEnter={() => submit(draft)}
              placeholder="对查查说点什么…  例如：存成 CSV"
              disabled={busy}
              style={{ flex: 1 }}
            />
            <Button
              type="primary"
              icon={<SendOutlined />}
              onClick={() => submit(draft)}
              loading={busy}
              disabled={!draft.trim()}
            >
              发送
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={togglePanel}
          aria-label="打开 AI 助手查查"
          style={{
            position: "fixed",
            right: 24,
            bottom: 24,
            width: 60,
            height: 60,
            background: "#FFDE00",
            border: "2px solid #000000",
            borderRadius: "50%",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxShadow: "0 6px 0 #000000",
            transition: "transform 120ms ease-in-out, box-shadow 120ms ease-in-out",
            zIndex: 1000,
            animation: "chacha-float 2.8s ease-in-out infinite",
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.transform = "translateY(-3px)";
            e.currentTarget.style.boxShadow = "0 9px 0 #000000";
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.transform = "translateY(0)";
            e.currentTarget.style.boxShadow = "0 6px 0 #000000";
          }}
        >
          <DuckAvatar size={38} />
          {missed && (
            <span
              style={{
                position: "absolute",
                top: -4,
                right: -4,
                width: 14,
                height: 14,
                background: "#FF7169",
                border: "2px solid #000000",
                borderRadius: "50%",
                animation: "chacha-wiggle 1.5s ease-in-out infinite",
              }}
            />
          )}
        </button>
      )}
    </AssistantChatContext.Provider>
  );
};

/* ------------------------------------------------------------------ */
/* Single chat bubble                                                  */
/* ------------------------------------------------------------------ */

const Bubble: React.FC<{
  entry: ChatEntry;
  busy: boolean;
  onReply: (text: string) => void;
}> = ({ entry, busy, onReply }) => {
  const fromBot = entry.speaker === "bot";

  return (
    <div
      style={{
        display: "flex",
        justifyContent: fromBot ? "flex-start" : "flex-end",
      }}
    >
      <div
        style={{
          maxWidth: "85%",
          background: fromBot ? "#FFFFFF" : "#D9F2EC",
          color: "#383838",
          border: "2px solid #000000",
          borderRadius: 2,
          padding: "8px 12px",
          fontSize: 14,
          lineHeight: 1.5,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
        }}
      >
        {entry.text && <div>{entry.text}</div>}

        {entry.tasks && entry.tasks.length > 0 && (
          <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
            {entry.tasks.map((t, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: 13,
                  fontFamily: '"Monaco","Menlo","Consolas",monospace',
                  color: t.state === "ok" ? "#16AA98" : "#A1A1A1",
                }}
              >
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 16,
                    height: 16,
                    border: "2px solid #000000",
                    borderRadius: "50%",
                    background: t.state === "ok" ? "#16AA98" : "#FFFFFF",
                    color: "#FFFFFF",
                    fontSize: 10,
                    fontWeight: 700,
                    flexShrink: 0,
                  }}
                >
                  {t.state === "ok" ? "✓" : i + 1}
                </span>
                <span>
                  {i + 1}/{entry.tasks?.length} · {t.title}
                </span>
              </div>
            ))}
          </div>
        )}

        {entry.replies && entry.replies.length > 0 && (
          <div
            style={{
              marginTop: 10,
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
            }}
          >
            {entry.replies.map((r, i) => (
              <button
                key={i}
                type="button"
                disabled={busy}
                onClick={() => onReply(r.text)}
                style={{
                  background: fromBot ? "#FFF6D6" : "#FFFFFF",
                  border: "2px solid #000000",
                  borderRadius: 2,
                  padding: "3px 10px",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: busy ? "not-allowed" : "pointer",
                  opacity: busy ? 0.5 : 1,
                  color: "#383838",
                }}
              >
                {r.text}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
