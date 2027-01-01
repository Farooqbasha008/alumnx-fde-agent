from matplotlib.patches import FancyBboxPatch, FancyArrowPatch
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

GREEN = "#008069"
INK = "#111b21"
SOFT = "#667781"
BOX = "#ffffff"
FILL = {"client": "#e6f4f1", "server": "#eef2f4", "model": "#dff0ea", "store": "#fff3e0", "tool": "#e8eef9"}

fig, ax = plt.subplots(figsize=(16, 9), dpi=110)
ax.set_xlim(0, 16); ax.set_ylim(0, 9); ax.axis("off")

def box(x, y, w, h, title, lines, kind="server", fs=11, tfs=12):
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.02,rounding_size=0.12",
                                linewidth=1.4, edgecolor=GREEN if kind != "store" else "#d98324",
                                facecolor=FILL[kind], zorder=2))
    ax.text(x + w/2, y + h - 0.22, title, ha="center", va="top", fontsize=tfs, fontweight="bold", color=INK, zorder=3)
    for i, line in enumerate(lines):
        ax.text(x + w/2, y + h - 0.52 - i*0.26, line, ha="center", va="top", fontsize=fs, color=SOFT, zorder=3)

def arrow(x1, y1, x2, y2, label="", color=GREEN, style="-|>", rad=0.0):
    ax.add_patch(FancyArrowPatch((x1, y1), (x2, y2), arrowstyle=style, mutation_scale=16,
                                 linewidth=1.5, color=color, connectionstyle=f"arc3,rad={rad}", zorder=1))
    if label:
        ax.text((x1+x2)/2, (y1+y2)/2 + 0.13, label, ha="center", va="bottom", fontsize=9, color=color, zorder=4)

ax.set_ylim(0, 9.2)
ax.text(0.2, 9.05, "Alumnx AI Labs assistant — request flow", fontsize=17, fontweight="bold", color=INK)
ax.text(0.2, 8.78, "One customer turn, four stages. Each stage writes its own token and cost row.", fontsize=11, color=SOFT)

# Column 1 - client
box(0.25, 5.6, 2.5, 1.75, "Customer", ["WhatsApp-style chat", "in the browser", "", "pdf.js / mammoth", "read the resume", "locally"], kind="client", fs=10)
# Column 2 - api
box(3.35, 5.9, 2.35, 1.35, "/api/chat", ["serverless function", "cookie identity", "rate + spend caps"], fs=10)
arrow(2.75, 6.65, 3.35, 6.55, "message")

# Router
box(6.3, 5.9, 2.5, 1.35, "1. Router", ["Flash-Lite, JSON", "intent + category", "cheap, no context"], kind="model", fs=10)
arrow(5.7, 6.55, 6.3, 6.55)

# Three action paths
box(9.6, 7.35, 3.1, 1.25, "2a. Hybrid retrieval", ["BM25 + embeddings, fused", "whole parent sections", "vectors ship with the code"], fs=10)
box(9.6, 5.55, 3.1, 1.25, "2b. MCP: jobs board", ["search_jobs_by_keyword", "search_jobs_by_resume", "read-only"], kind="tool", fs=10)
box(9.6, 3.75, 3.1, 1.25, "2c. Resume profile", ["skills, domains,", "seniority as JSON"], kind="model", fs=10)
arrow(8.8, 6.9, 9.6, 7.85, "kb question")
arrow(8.8, 6.55, 9.6, 6.15, "job search")
arrow(8.8, 6.2, 9.6, 4.4, "resume upload")

# Rank
box(13.25, 5.55, 2.5, 1.25, "Re-rank", ["skill overlap +", "title match,", "dedupe, fit %"], fs=10)
arrow(12.7, 6.15, 13.25, 6.15, "")
arrow(12.7, 4.4, 13.25, 5.9, "", rad=-0.15)

# Answer
box(13.25, 7.35, 2.5, 1.25, "3. Write", ["Flash-Lite, grounded,", "cites sections,", "refuses when unsure"], kind="model", fs=10)
arrow(12.7, 7.9, 13.25, 7.95)

# Sentiment runs in parallel, under the router
box(6.3, 3.45, 2.5, 1.15, "4. Sentiment", ["Flash-Lite, JSON", "in parallel with 2-3"], kind="model", fs=10)
arrow(7.4, 5.9, 7.4, 4.6, "", color="#7aa7a0")
ax.text(7.55, 5.15, "parallel", fontsize=9, color="#7aa7a0")

# Reply back to the customer along the top
arrow(14.5, 8.6, 1.5, 8.6, "", color=SOFT)
arrow(14.5, 7.35, 14.5, 8.6, "", color=SOFT)
arrow(1.5, 8.6, 1.5, 7.35, "", color=SOFT)
ax.text(7.6, 8.72, "reply: message + job cards + sources + feedback buttons", fontsize=9.5, color=SOFT)

# Store
box(3.9, 0.45, 3.2, 1.35, "Redis (Upstash, REST)", ["messages · usage ledger", "feedback · sentiment · categories"], kind="store", fs=10)
box(8.0, 0.45, 2.6, 1.35, "/api/analytics", ["aggregates the ledger"], fs=10)
box(11.4, 0.45, 3.2, 1.35, "Dashboard", ["categories · sentiment", "tokens · cost · conversations"], fs=10)
arrow(7.2, 3.45, 6.2, 1.8, "", color="#d98324", rad=0.1)

ax.text(9.0, 1.95, "every stage writes a row", fontsize=9, color="#d98324")
arrow(7.1, 1.12, 8.0, 1.12, "", color="#d98324")
arrow(10.6, 1.12, 11.4, 1.12, "", color="#d98324")

ax.text(0.25, 0.25, "Keys and the MCP link live in environment variables only. post_job is never called. Resume text is sent, the file is not.",
        fontsize=9.5, color=SOFT)

plt.tight_layout()
plt.savefig("assets/architecture.png", bbox_inches="tight", facecolor="white")
print("saved assets/architecture.png")
