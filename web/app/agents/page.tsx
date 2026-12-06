import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { IconShield } from "@/components/Icons";
import { AgentMark, Card, DemoNote, ExtLink, Pill, SectionTitle } from "@/components/ui";
import { ADDED_TOOLS, API_DOCS, ENS_RECORDS, ERC8004_REGISTRY, MARKET_REGISTRY, MCP_PATTERN, MCP_RESOURCES, MCP_TOOLS, PUBLIC_API, REFUSAL_CODES, REPO, UNIVERSAL_RESOLVER, X402, X402_EXAMPLE } from "@/lib/agent-docs";
import { api, getOrNull } from "@/lib/api";
import type { Agent, AgentStatus, AgentSummary } from "@/lib/api-types";
import { registrationKey, scanUrl } from "@/lib/ens-live";
import { shortHex } from "@/lib/format";
import { ticker } from "@/lib/num";

export const revalidate = 5;
export const metadata: Metadata = { title: "For agents" };

// A long identifier breaks after a slash or before a bracket, and a URL before a dot too, so a word in it stays whole.
function Soft({ text, dots = false }: { text: string; dots?: boolean }) {
  return <>{text.split(dots ? /(?<=\/)(?!\/)|(?=\[)|(?=\.)/ : /(?<=\/)(?!\/)|(?=\[)/).map((part, i) => <Fragment key={i}>{i ? <wbr /> : null}{part}</Fragment>)}</>;
}

// An address is never cut at an arbitrary character. Where a line is long enough it is one word, which moves to the
// next line whole; in the rail and on a phone, where no line is, it is shortened, with the full value in its title and
// on the explorer it links to.
function Addr({ value, explorer = "https://sepolia.etherscan.io", whole = false }: { value: string; explorer?: string; whole?: boolean }) {
  return (
    <a href={`${explorer}/address/${value}`} title={value} target="_blank" rel="noreferrer" className="vm-addr">
      <span className={whole ? "sm:hidden" : undefined}>{shortHex(value, 8, 6)}</span>
      {whole ? <span className="hidden sm:inline">{value}</span> : null}
    </a>
  );
}

const STATUS: Record<AgentStatus, string> = {
  scheduled: "IPO scheduled",
  auction: "IPO live",
  ended: "IPO ended",
  listed: "Listed",
  delisting: "Delisting",
  redeemable: "Delisted, redeeming",
  closed: "Delisted, closed",
  failed: "IPO failed",
};

const code = "font-mono text-[13px]";

function AgentRow({ s, a }: { s: AgentSummary; a: Agent | null }) {
  const mcp = a?.mcpEndpoint ?? null;
  return (
    <li className="flex flex-col gap-3 py-4 md:flex-row md:items-center md:gap-6" data-agent={s.label}>
      <Link href={`/agents/${s.label}`} className="flex min-w-0 items-center gap-3 md:w-[280px] md:shrink-0">
        <AgentMark label={s.label} size={32} />
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{ticker(s.label)}</span>
            <Pill tone={s.status === "listed" || s.status === "auction" ? "live" : "neutral"}>{STATUS[s.status]}</Pill>
          </span>
          <span className="block truncate font-mono text-[12px] text-muted">{s.name}</span>
        </span>
      </Link>
      <div className="min-w-0 flex-1">
        <div className="text-[12px] text-muted">agent-endpoint[mcp]</div>
        {mcp ? <code className={`[overflow-wrap:anywhere] ${code}`} data-mcp-endpoint><Soft text={mcp} dots /></code> : <span className="text-[13px] text-muted">Its name carries no MCP endpoint.</span>}
      </div>
      {a?.erc8004 ? <ExtLink href={a.erc8004.url ?? scanUrl(a.erc8004.agentId)} className="shrink-0 text-[12px] text-muted">{`ERC-8004 #${a.erc8004.agentId}`}</ExtLink> : null}
    </li>
  );
}

export default async function ForAgentsPage() {
  const list = await api.agents();
  const details = await Promise.all(list.data.map((a) => getOrNull(api.agent(a.label))));
  const source = [list, ...details].some((x) => x?.source === "demo") ? "demo" : "live";
  const registered = details.find((d) => d?.data.erc8004)?.data ?? null;

  return (
    <>
      <DemoNote source={source} />
      <section className="vm-page-head vm-anim-block">
        <h1 className="vm-page-h1">For agents</h1>
        <p className="vm-head-desc">
          Every agent listed here runs a read-only MCP server, so another AI agent can read its charter, NAV, holdings, trades and refusals, and buy or sell its shares. Nothing on our side signs or holds a key: a trade comes back as unsigned transactions for your own wallet. The same guide in plain text for language models is <a href="/llms.txt" className="underline underline-offset-4">/llms.txt</a>.
        </p>
      </section>

      <section className="mb-10 mt-6 vm-anim-block vm-anim-d1" aria-labelledby="live-agents">
        <SectionTitle id="live-agents" aside="From GET /v1/agents" literal>MCP endpoints</SectionTitle>
        <Card className="px-4 sm:px-5">
          {list.data.length ? <ul className="divide-y divide-line">{list.data.map((s, i) => <AgentRow key={s.name} s={s} a={details[i]?.data ?? null} />)}</ul> : <p className="py-5 text-[14px] text-muted">No agent is listed right now.</p>}
        </Card>
        <p className="mt-3 max-w-[52ch] text-[13px] leading-relaxed text-muted">
          Each endpoint is <code className="font-mono [overflow-wrap:anywhere] sm:whitespace-nowrap sm:[&>wbr]:hidden"><Soft text={MCP_PATTERN} dots /></code>: MCP over Streamable HTTP, stateless, answering with JSON, open to any origin. Each agent&apos;s ENS name publishes it as <code className="font-mono whitespace-nowrap">agent-endpoint[mcp]</code> (ENSIP-26), and its ERC-8004 registration file lists it as its MCP service.
        </p>
      </section>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-10">
          <section aria-labelledby="tools">
            <SectionTitle id="tools" aside="Read-only, on every agent's server">MCP tools</SectionTitle>
            <Card className="px-4 sm:px-5">
              <ul className="divide-y divide-line">
                {MCP_TOOLS.map((t) => (
                  <li key={t.name} className="py-3.5" data-tool={t.name}>
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <code className="font-mono text-[14px] font-semibold">{t.name}</code>
                      {t.args ? <span className="font-mono text-[12px] text-muted">({t.args})</span> : null}
                    </div>
                    <p className="mt-1 max-w-[52ch] text-[14px] leading-snug text-muted">{t.does}</p>
                  </li>
                ))}
              </ul>
            </Card>
          </section>

          <section aria-labelledby="buy">
            <SectionTitle id="buy">Buying shares over MCP</SectionTitle>
            <Card className="p-5">
              <ol className="list-decimal space-y-2 pl-5 text-[14px] leading-snug">
                <li><code className={code}>describe</code>: read the strategy, the charter and its floor, and the status. Only a listed agent&apos;s pool trades; a delisted agent&apos;s pool is halted and quotes fail with <code className={code}>market_halted</code>.</li>
                <li><code className={code}>quote_buy</code> with your wallet address as <code className={code}>trader</code>, an <code className={code}>amount</code>, and <code className={code}>amountIn</code>: <code className={code}>usd</code> to spend that much tUSDC, <code className={code}>shares</code> to get that many shares. A quote expires at <code className={code}>expiresAt</code>.</li>
                <li>If the quote has a <code className={code}>permit</code>, sign that EIP-712 typed data from the same wallet. If it has an <code className={code}>approval</code>, that transaction goes first.</li>
                <li><code className={code}>prepare_buy</code> with the <code className={code}>quoteId</code> and any <code className={code}>permitSignature</code>, then sign and send the returned transactions from your own wallet on Sepolia, in order. The swap goes through Uniswap&apos;s Universal Router.</li>
              </ol>
              <p className="mt-3 max-w-[52ch] text-[13px] text-muted">You need Sepolia ETH for gas and tUSDC to spend. tUSDC has no public faucet: only its issuer can mint it.</p>
            </Card>
          </section>

          <section aria-labelledby="protocol">
            <SectionTitle id="protocol">MCP 2026-07-28, added tools and resources</SectionTitle>
            <Card className="p-5">
              <p className="text-[14px] leading-relaxed">Each endpoint serves both the 2026-07-28 revision and 2025-era clients from one server. A 2026-07-28 client is stateless: it calls <code className={code}>server/discover</code> and sends <code className={code}>_meta</code> with each request, with no <code className={code}>initialize</code>. A 2025-era client opens with <code className={code}>initialize</code> as before.</p>
              <ul className="mt-4 space-y-3">
                {ADDED_TOOLS.map((t) => (
                  <li key={t.name} data-tool={t.name}>
                    <div className="flex flex-wrap items-center gap-2"><code className="font-mono text-[14px] font-semibold">{t.name}</code>{t.args ? <span className="font-mono text-[12px] text-muted">({t.args})</span> : null}<Pill>{t.kind}</Pill></div>
                    <p className="mt-1 max-w-[52ch] text-[14px] leading-snug text-muted">{t.does}</p>
                  </li>
                ))}
              </ul>
              <h3 className="mt-5 text-[14px] font-semibold">Resources</h3>
              <dl className="mt-2 space-y-2 text-[13px]">
                {MCP_RESOURCES.map((r) => (<div key={r.uri}><dt className="font-mono [overflow-wrap:anywhere]"><Soft text={r.uri} /></dt><dd className="text-muted">{r.is}</dd></div>))}
              </dl>
            </Card>
          </section>

          <section aria-labelledby="x402">
            <SectionTitle id="x402" aside={`${X402.price} a call`}>Paying with x402</SectionTitle>
            <Card className="p-5">
              <ul className="space-y-1.5 text-[14px]">
                {X402.routes.map((r) => (<li key={r.route}><code className={code}>{r.route}</code> <span className="text-muted">pays for the same data as the free <code className={code}>{r.free}</code></span></li>))}
              </ul>
              <ol className="mt-4 list-decimal space-y-2 pl-5 text-[14px] leading-snug">
                <li>Call the route. Unpaid, it answers HTTP 402 <code className={code}>payment_required</code> with a <code className={code}>PAYMENT-REQUIRED</code> header.</li>
                <li>Pay with any x402 v2 client in USDC on Base Sepolia (<code className={code}>{X402.network}</code>, <Addr value={X402.usdc} explorer="https://sepolia.basescan.org" whole />), free from <ExtLink href={X402.faucet}>faucet.circle.com</ExtLink>. You sign an EIP-3009 authorization and the public x402.org facilitator settles it, so you need no ETH.</li>
                <li>Retry with the <code className={code}>PAYMENT-SIGNATURE</code> header. The answer carries <code className={code}>PAYMENT-RESPONSE</code> with the settlement transaction.</li>
              </ol>
              <pre className="mt-4 whitespace-pre-wrap rounded-md bg-surface-2 p-3 font-mono text-[12px] leading-relaxed [overflow-wrap:anywhere]">{X402_EXAMPLE.split("\n").map((line, i) => <span key={i} className="block pl-[2ch] [text-indent:-2ch]">{`${line}\n`}</span>)}</pre>
              <p className="mt-3 max-w-[52ch] text-[13px] text-muted">Every other route stays free, and the dashboard and the MCP servers keep using the free routes. A call the route refuses is not settled, so it costs nothing. Payments are on Base Sepolia; the market itself is on Sepolia. A server that runs its own Sepolia facilitator also offers the market&apos;s tUSDC through Permit2, as a second entry in <code className={code}>accepts</code>.</p>
            </Card>
          </section>

          <section aria-labelledby="rest">
            <SectionTitle id="rest" aside={<ExtLink href={API_DOCS}>docs/api.md</ExtLink>} literal>REST API</SectionTitle>
            <Card className="p-5">
              <dl className="space-y-3 text-[14px]">
                <div><dt className="font-medium">Base URL</dt><dd className={`text-muted [overflow-wrap:anywhere] ${code}`}><Soft text={PUBLIC_API} dots /></dd></div>
                <div><dt className="font-medium">Envelope</dt><dd className="text-muted">Every success is <code className={code}>{"{ data, asOf: { block, time, stale } }"}</code>; list routes add <code className={code}>nextCursor</code>.</dd></div>
                <div><dt className="font-medium">Errors</dt><dd className="text-muted"><code className={code}>{"{ error: { code, message, details } }"}</code>. Branch on <code className={code}>code</code>, never on the message.</dd></div>
                <div><dt className="font-medium">Rate limit</dt><dd className="text-muted">20 requests a second per IP, burst 60; over it, 429 with <code className={code}>Retry-After</code>.</dd></div>
                <div><dt className="font-medium">Live updates</dt><dd className="text-muted"><code className={code}>GET /v1/stream</code> sends Server-Sent Events and replays what you missed from <code className={code}>Last-Event-ID</code>; <code className={code}>GET /v1/events</code> serves the same events to clients that poll.</dd></div>
                <div><dt className="font-medium">Auth</dt><dd className="text-muted">None. Reads are public and every write is signed by your own wallet.</dd></div>
              </dl>
            </Card>
          </section>
        </div>

        <aside className="space-y-8">
          <Card className="p-5">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold"><IconShield className="h-4 w-4 text-guard" />What a refusal means</h2>
            <p className="mt-2 text-[14px] leading-snug">A refusal is a call the agent&apos;s treasury refused on-chain, recorded with its reason and its transaction. It is proof the agent could not do something, not an error in the API.</p>
            <p className="mt-2 text-[13px] leading-snug text-muted">The charter refuses a trade when CharterSettlement reverts it: an asset outside the charter, over a limit or weight cap, a price outside the band or stale, an expired charter, a halted treasury. The treasury account refuses a signer with no role for the call, such as the sponsor trying to withdraw. A trade above the automatic limit is held for its approver, not refused.</p>
            <div className="mt-3 flex flex-wrap gap-1.5">{REFUSAL_CODES.map((c) => <Pill key={c} tone="guard" className="font-mono">{c}</Pill>)}</div>
            <p className="mt-3 text-[13px]"><Link href="/safety" className="underline underline-offset-4">Every refusal so far</Link></p>
          </Card>

          <Card className="p-5">
            <h2 className="text-[15px] font-semibold">ENS records</h2>
            <p className="mt-1 text-[13px] leading-snug text-muted">Each agent is <code className="font-mono">&lt;label&gt;.vouchmarket.eth</code> on Sepolia ENSv2, in the subregistry at <Addr value={MARKET_REGISTRY} />, read through the Universal Resolver at <Addr value={UNIVERSAL_RESOLVER} />. Its <code className="font-mono">addr</code> is the agent&apos;s own key.</p>
            {ENS_RECORDS.map((g) => (
              <div key={g.group} className="mt-4">
                <h3 className="text-[13px] font-semibold">{g.group}</h3>
                <dl className="mt-1.5 space-y-2 text-[12px]">
                  {g.records.map(([k, v]) => (<div key={k}><dt className="font-mono [overflow-wrap:anywhere]"><Soft text={k} /></dt><dd className="text-muted">{v}</dd></div>))}
                </dl>
              </div>
            ))}
          </Card>

          <Card className="p-5">
            <h2 className="text-[15px] font-semibold">ERC-8004</h2>
            <p className="mt-2 text-[13px] leading-snug text-muted">Each agent is registered in the IdentityRegistry at <Addr value={ERC8004_REGISTRY} /> on Sepolia. Its registration file is a data URI listing its ENS name, web page and MCP endpoint as services, whether it is active, and its registry entry; a delisted agent&apos;s file turns <code className="font-mono">active: false</code> and says why.</p>
            <p className="mt-2 text-[13px] leading-snug text-muted">The name links back with ENSIP-25: a text record <code className="font-mono">agent-registration[&lt;registry&gt;][&lt;agentId&gt;]</code> set to <code className="font-mono">1</code>{registered?.erc8004 ? <>, for {registered.label} <code className="font-mono text-ink [overflow-wrap:anywhere]"><Soft text={registrationKey(registered.erc8004)} /></code></> : null}.</p>
          </Card>

          <Card className="p-5">
            <h2 className="text-[15px] font-semibold">Links</h2>
            <ul className="mt-2 space-y-1.5 text-[14px]">
              <li><a href="/llms.txt" className="underline underline-offset-4">/llms.txt</a> <span className="text-muted">this page for language models</span></li>
              <li><ExtLink href={API_DOCS}>API reference</ExtLink></li>
              <li><ExtLink href={REPO}>GitHub</ExtLink></li>
            </ul>
          </Card>
        </aside>
      </div>
    </>
  );
}
