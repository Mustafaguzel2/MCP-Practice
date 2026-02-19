import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { CreateMessageResultSchema } from "@modelcontextprotocol/sdk/types.js";

const USERS_JSON_PATH = path.join(process.cwd(), "src", "data", "users.json");

type UserRecord = {
  id: string;
  name: string;
  email: string;
  address: string;
  phone: string;
};

async function loadUsers(): Promise<UserRecord[]> {
  try {
    const data = await fs.readFile(USERS_JSON_PATH, "utf-8");
    const trimmed = data.trim();
    if (!trimmed) return [];
    return JSON.parse(trimmed) as UserRecord[];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

const server = new McpServer(
  {
    name: "practice-mcp-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      resources: {},
      tools: {},
      prompts: {},
    },
  },
);

server.registerResource(
  "users-detail",
  new ResourceTemplate("users://{userId}/profile", {
    list: undefined,
  }),
  {
    description: "Get a user by id",
  },
  async (uri, { userId }) => {
    const users = await loadUsers();
    const user = users.find((u) => u.id === userId);
    if (user === undefined) {
      return {
        contents: [
          { uri: uri.href, text: "User not found", mimeType: "text/plain" },
        ],
      };
    }
    return {
      contents: [
        {
          uri: uri.href,
          text: JSON.stringify(user),
          mimeType: "application/json",
        },
      ],
    };
  },
);

server.registerResource(
  "users",
  "users://all",
  {
    description: "Get all users from the database",
  },
  async (uri) => {
    const users = await loadUsers();
    return {
      contents: [
        {
          uri: uri.href,
          text: JSON.stringify(users),
          mimeType: "application/json",
        },
      ],
    };
  },
);

server.registerTool(
  "create-random-user",
  {
    description: "Create a random user in the database",
  },
  async () => {
    let response;
    try {
      response = await server.server.request(
        {
          method: "sampling/createMessage",
          params: {
            messages: [
              {
                role: "user",
                content: {
                  type: "text" as const,
                  text: "Generate fake user data: a single JSON object with keys name, email, address, phone. Use realistic values. Return only the JSON, no other text or markdown, so it can be used with JSON.parse.",
                },
              },
            ],
            maxTokens: 1000,
          },
        },
        CreateMessageResultSchema,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [
          {
            type: "text" as const,
            text: `Sampling not available or failed: ${msg}. Use create-user with explicit name, email, address, phone instead.`,
          },
        ],
      };
    }
    const content = Array.isArray(response.content) ? response.content[0] : response.content;
    if (!content || content.type !== "text") {
      return {
        content: [
          { type: "text" as const, text: "Failed to generate user data (no text response)." },
        ],
      };
    }
    try {
      const raw = content.text
        .trim()
        .replace(/^```json\n?|```\n?$/g, "")
        .replace(/```$/g, "");
      if (!raw || raw.length < 10) {
        return {
          content: [
            {
              type: "text" as const,
              text: "No or empty response from model. Use create-user with explicit name, email, address, phone instead.",
            },
          ],
        };
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return {
          content: [
            {
              type: "text" as const,
              text: "Model response was not valid JSON. Use create-user with explicit name, email, address, phone instead.",
            },
          ],
        };
      }
      const fakeUser = {
        name: String(parsed.name ?? ""),
        email: String(parsed.email ?? ""),
        address: String(parsed.address ?? ""),
        phone: String(parsed.phone ?? ""),
      };
      if (!fakeUser.name || !fakeUser.email || !fakeUser.address || !fakeUser.phone) {
        return {
          content: [
            {
              type: "text" as const,
              text: "LLM response missing name, email, address or phone. Use create-user with explicit fields instead.",
            },
          ],
        };
      }
      const id = await createUser(fakeUser);
      return {
        content: [
          { type: "text" as const, text: `Created user with id: ${id}` },
        ],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [
          {
            type: "text" as const,
            text: `Failed to create user: ${msg}. Ensure the client supports sampling, or use create-user with explicit arguments.`,
          },
        ],
      };
    }
  },
);

server.registerTool(
  "create-user",
  {
    description: "Create a new user in the database",
    inputSchema: {
      name: z.string().describe("The name of the user"),
      email: z.string().describe("The email of the user"),
      address: z.string().describe("The address of the user"),
      phone: z.string().describe("The phone number of the user"),
    },
  },
  async (args) => {
    try {
      const id = await createUser(args);
      return {
        content: [
          { type: "text" as const, text: `Created user with id: ${id}` },
        ],
      };
    } catch {
      return {
        content: [{ type: "text" as const, text: "Failed to create user" }],
      };
    }
  },
);

server.registerPrompt(
  "generate-fake-user",
  {
    description: "Generate a fake user based on a given name",
    argsSchema: {
      name: z.string().describe("The name of the user"),
    },
  },
  ({ name }) => {
    return {
      messages: [
        {
          role: "user",
          content: {
            type: "text" as const,
            text: `Generate a fake user based on a given name: ${name}. The user should have a name, email, address and phone number`,
          },
        },
      ],
    };
  },
);

async function createUser(user: {
  name: string;
  email: string;
  address: string;
  phone: string;
}): Promise<string> {
  const users = await loadUsers();
  const id = String(users.length + 1);
  users.push({ id, ...user });
  await fs.writeFile(USERS_JSON_PATH, JSON.stringify(users, null, 2));
  return id;
}
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main();
