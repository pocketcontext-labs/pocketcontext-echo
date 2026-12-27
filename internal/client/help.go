package client

import (
	"fmt"
	"os"
	"strings"
)

type helpEntry struct {
	usage   string
	summary string
	example string
}

var commandHelp = map[string]helpEntry{
	"init":           {"init [--port N] [--password-stdin]", "Create an Echo project, database and account.", "pocketcontext-echo init"},
	"open":           {"open [--no-browser] [--public]", "Open the Echo reader, signed in.", "pocketcontext-echo open"},
	"serve":          {"serve [--domain HOST [--mcp]]", "Serve Echo locally or on a public HTTPS origin.", "pocketcontext-echo serve --domain echo.example.com --headless --mcp"},
	"start":          {"start [--take-over]", "Start the local Echo background server.", "pocketcontext-echo start"},
	"ensure-running": {"ensure-running [--take-over]", "Ensure the local Echo background server is running.", "pocketcontext-echo ensure-running"},
	"stop":           {"stop", "Stop the local Echo server and flush changes.", "pocketcontext-echo stop"},
	"status":         {"status", "Show Echo project and server status.", "pocketcontext-echo status"},
	"flush":          {"flush", "Flush the working database back to the synced snapshot.", "pocketcontext-echo flush"},
	"recover":        {"recover --keep local|synced", "Resolve a synced database conflict.", "pocketcontext-echo recover --keep local"},
	"backup":         {"backup --out FILE", "Create a sanitized portable backup ZIP.", "pocketcontext-echo backup --out echo-backup.zip"},
	"restore":        {"restore FILE [--owner-email EMAIL]", "Restore a sanitized portable backup ZIP.", "pocketcontext-echo restore echo-backup.zip"},
	"password":       {"password [--password-stdin]", "Change the reader password.", "pocketcontext-echo password"},
	"skill":          {"skill [--agent NAME] [--dir PATH]", "Install the Echo agent skill.", "pocketcontext-echo skill"},
	"whoami":         {"whoami", "Show the signed-in account.", "pocketcontext-echo whoami"},
	"schema":         {"schema", "List SQL-readable tables, columns, and search indexes.", "pocketcontext-echo schema"},
	"sql":            {"sql QUERY", "Run a read-only SQL SELECT.", "pocketcontext-echo sql \"SELECT title, last_message_at, message_count FROM chats ORDER BY last_message_at DESC LIMIT 20\""},
	"query":          {"query QUERY", "Alias for sql.", "pocketcontext-echo query \"SELECT sender_name, body, sent_at FROM messages ORDER BY sent_at DESC LIMIT 10\""},
	"read":           {"read OP [JSON]", "Call an Echo read operation (workspace.info, stats.overview, chat.list, chat.get, contact.list, contact.get, message.list, ingest.runs, token.list, settings.get).", "pocketcontext-echo read stats.overview"},
	"write":          {"write OP [JSON]", "Call an Echo write operation (ingest.batch, import.chat, chat.note, contact.note, token.create, token.revoke).", "pocketcontext-echo write token.create '{\"label\":\"Chrome\"}'"},
	"search":         {"search TERMS [--index messages|chats|contacts] [--limit N]", "Full-text FTS5 search over captured WhatsApp data.", "pocketcontext-echo search \"dinner\" --index messages --limit 10"},
	"login-code":     {"login-code [--ttl SECONDS]", "Issue a one-time sign-in code.", "pocketcontext-echo login-code"},
	"login":          {"login --url URL [--code-stdin]", "Sign in to a remote Echo server.", "pocketcontext-echo login --url http://127.0.0.1:8110"},
	"logout":         {"logout --url URL", "Log out of a remote Echo server.", "pocketcontext-echo logout --url http://127.0.0.1:8110"},
	"tunnel":         {"tunnel serve | forward", "Run a private tailcat tunnel.", "pocketcontext-echo tunnel serve"},
	"help":           {"help [COMMAND]", "Show usage or help for one command.", "pocketcontext-echo help search"},
}

func wantsHelp(argv []string) bool {
	for _, a := range argv {
		if a == "--help" || a == "-h" {
			return true
		}
	}
	return false
}

func helpTopic(argv []string) (string, error) {
	if len(argv) == 0 {
		return "", nil
	}
	topic := strings.TrimSpace(argv[0])
	if _, ok := commandHelp[topic]; !ok {
		return "", fail(2, "unknown help topic %q", topic)
	}
	return topic, nil
}

func printHelp(topic string) error {
	if topic == "" {
		fmt.Fprint(os.Stdout, Usage)
		return nil
	}
	e, ok := commandHelp[topic]
	if !ok {
		return fail(2, "unknown help topic %q", topic)
	}
	fmt.Fprintf(os.Stdout, "Usage: pocketcontext-echo %s\n\n%s\n\nExample:\n  %s\n", e.usage, e.summary, e.example)
	return nil
}
