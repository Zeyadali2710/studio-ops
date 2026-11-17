# OPS-PRIV-01 erasure webhook

Studio can request immediate deletion of its customer content copies in Ops:

```http
POST /hooks/erasure
Content-Type: application/json
X-Ops-Timestamp: <Unix seconds>
X-Ops-Signature: sha256=<hex HMAC-SHA256>

{"references":["<Studio support request reference>","<Ops case-id prefix>"]}
```

Sign the UTF-8 string `<timestamp>.<raw JSON body>` with `ERASURE_WEBHOOK_SECRET`, using the same five-minute replay window as `/hooks/inbound-email`. If the secret is unset, the endpoint returns 401. Unknown references are ignored; the response reports matched references and redaction counts.
