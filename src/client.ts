import "dotenv/config";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { select, input, confirm } from "@inquirer/prompts";
import {
  CreateMessageRequestSchema,
  Prompt,
  PromptMessage,
  Resource,
  ResourceTemplate,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText, jsonSchema, ToolSet } from "ai";

const mcp = new Client(
  {
    name: "practice-mcp-client",
    version: "1.0.0",
  },
  { capabilities: { sampling: {} } },
);

const transport = new StdioClientTransport({
  command: "node",
  args: ["dist/server.js"],
  stderr: "ignore",
});

const google = createGoogleGenerativeAI({
  apiKey: process.env.GOOGLE_API_KEY,
});

async function main() {
  await mcp.connect(transport);
  const [promptsResult, toolsResult, resourcesResult, resourceTemplatesResult] =
    await Promise.all([
      mcp.listPrompts(),
      mcp.listTools(),
      mcp.listResources(),
      mcp.listResourceTemplates(),
    ]);
  const tools: Tool[] = toolsResult.tools;
  const resources: Resource[] = resourcesResult.resources;
  const resourceTemplates: ResourceTemplate[] =
    resourceTemplatesResult.resourceTemplates;
  const prompts: Prompt[] = promptsResult.prompts;

  mcp.setRequestHandler(CreateMessageRequestSchema, async (request) => {
    const texts: string[] = [];
    for (const message of request.params.messages) {
      const text = await handleServerMessagePrompt(message as PromptMessage);
      if (text != null) {
        texts.push(text);
      }
    }
    return {
      role: "user",
      model: "gemini-2.5-flash",
      stopReason: "endTurn",
      content: {
        type: "text",
        text: texts.join("\n"),
      },
    };
  });

  console.log("You are connected to the MCP server");
  while (true) {
    const option = await select({
      message: "What would you like to do ?",
      choices: ["Query", "Tools", "Resources", "Prompts", "Exit"],
    });
    switch (option) {
      case "Tools":
        const toolName = await select({
          message: "Select a tool",
          choices: tools.map((tool) => ({
            name: tool.annotations?.title || tool.name,
            value: tool.name,
            description: tool.description || "No description available",
          })),
        });
        const tool = tools.find((tool) => tool.name === toolName);
        if (tool == null) {
          console.error(`Tool ${toolName} not found`);
        } else {
          await handleTool(tool);
        }
        break;
      case "Resources":
        const resourceUri = await select({
          message: "Select a resource",
          choices: [
            ...resources.map((resource) => ({
              name: resource.name,
              value: resource.uri,
              description: resource.description || "No description available",
            })),
            ...resourceTemplates.map((resourceTemplate) => ({
              name: resourceTemplate.name,
              value: resourceTemplate.uriTemplate,
              description:
                resourceTemplate.description || "No description available",
            })),
          ],
        });
        const uri =
          resources.find((resource) => resource.uri === resourceUri)?.uri ??
          resourceTemplates.find(
            (resourceTemplate) => resourceTemplate.uriTemplate === resourceUri,
          )?.uriTemplate ??
          null;
        if (uri == null) {
          console.error(`Resource ${resourceUri} not found`);
        } else {
          await handleResource(uri);
        }
        break;
      case "Prompts":
        const promptName = await select({
          message: "Select a prompt",
          choices: prompts.map((prompt) => ({
            name: prompt.name,
            value: prompt.name,
          })),
        });
        const prompt = prompts.find((prompt) => prompt.name === promptName);
        if (prompt == null) {
          console.error(`Prompt ${promptName} not found`);
        } else {
          await handlePrompt(prompt);
        }
        break;
      case "Query":
        await handleQuery(tools);
        break;
      case "Exit":
        console.log("Exiting...");
        await mcp.close();
        process.exit(0);
    }
  }
}

async function handleQuery(tools: Tool[]) {
  const query = await input({ message: "Enter your query" });
  try {
    const { text, toolResults } = await generateText({
      model: google("gemini-2.0-flash"),
      prompt: query,
      tools: tools.reduce(
        (obj, tool) => ({
          ...obj,
          [tool.name]: {
            description: tool.description,
            inputSchema: jsonSchema(tool.inputSchema),
            execute: async (args: Record<string, unknown>) => {
              const result = await mcp.callTool({
                name: tool.name,
                arguments: args as Record<string, string>,
              });
              const content = result.content as Array<{
                type: string;
                text?: string;
              }>;
              return content[0]?.type === "text" && content[0].text
                ? content[0].text
                : JSON.stringify(result);
            },
          },
        }),
        {} as ToolSet,
      ),
    });
    console.log(
      text || //@ts-expect-error - toolResults is not typed
        toolResults[0]?.result?.content[0]?.text ||
        "No text generated",
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.includes("quota") || errorMessage.includes("429")) {
      console.error(
        "\n❌ API Quota Exceeded: You've reached the free tier limit (20 requests/day).\n" +
          "Please wait or upgrade your plan. See: https://ai.google.dev/gemini-api/docs/rate-limits\n",
      );
    } else {
      console.error(`\n❌ Error: ${errorMessage}\n`);
    }
  }
}
async function handlePrompt(prompt: Prompt) {
  const args: Record<string, string> = {};
  for (const arg of prompt.arguments ?? []) {
    args[arg.name] = await input({
      message: `Enter value for ${arg.name}:`,
    });
  }
  const res = await mcp.getPrompt({ name: prompt.name, arguments: args });
  for (const message of res.messages) {
    console.log(await handleServerMessagePrompt(message));
  }
}

async function handleServerMessagePrompt(message: PromptMessage) {
  if (message.content.type !== "text") return;

  console.log(message.content.text);

  const run = await confirm({
    message: "Do you want to run the prompt?",
    default: true,
  });
  if (!run) return;

  try {
    const { text } = await generateText({
      model: google("gemini-2.5-flash"),
      prompt: message.content.text,
    });
    return text;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.includes("quota") || errorMessage.includes("429")) {
      console.error(
        "\n❌ API Quota Exceeded: You've reached the free tier limit (20 requests/day).\n" +
          "Please wait or upgrade your plan. See: https://ai.google.dev/gemini-api/docs/rate-limits\n",
      );
    } else {
      console.error(`\n❌ Error: ${errorMessage}\n`);
    }
    return undefined;
  }
}

async function handleResource(uri: string) {
  let finalUri = uri;
  const paramMatches = uri.match(/{([^}]+)}/g);

  if (paramMatches != null) {
    for (const paramMatch of paramMatches) {
      const paramName = paramMatch.replace("{", "").replace("}", "");
      const paramValue = await input({
        message: `Enter value for ${paramName}:`,
      });
      finalUri = finalUri.replace(paramMatch, paramValue);
    }
  }
  const res = await mcp.readResource({ uri: finalUri });
  console.log(
    JSON.stringify(
      JSON.parse((res.contents[0] as { text: string }).text),
      null,
      2,
    ),
  );
}

async function handleTool(tool: Tool) {
  const args: Record<string, string> = {};
  for (const [key, value] of Object.entries(
    tool.inputSchema.properties ?? {},
  )) {
    args[key] = await input({
      message: `Enter value for ${key} (${(value as { type: string }).type}):`,
    });
  }
  const res = await mcp.callTool({ name: tool.name, arguments: args });
  console.log((res.content as [{ text: string }])[0].text);
}

main();
