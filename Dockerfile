FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643
LABEL org.opencontainers.image.source="https://github.com/CrabStudiosMC/Crabodactyl-MCP"
WORKDIR /app
COPY dist/crabodactyl-mcp.js ./crabodactyl-mcp.js
ENV MCP_HOST=0.0.0.0
USER bun
ENTRYPOINT ["bun", "/app/crabodactyl-mcp.js"]
