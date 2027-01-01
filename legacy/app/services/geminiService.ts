import { GoogleGenAI, Type } from "@google/genai";
import { Product } from "../types";

// Initialize Gemini
const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

export const extractProductsFromHtml = async (html: string, url: string): Promise<Product[]> => {
  try {
    // Truncate HTML to avoid token limits while keeping main content
    const cleanHtml = html.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gm, "")
                          .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gm, "")
                          .substring(0, 500000); 

    const prompt = `
      I have scraped the HTML from the following URL: ${url}.
      Analyze the HTML content below and extract a list of sellable items.
      
      Rules:
      1. Identify the main product list or the main product on the page.
      2. Ignore navigation, footers, "Recommended", "Recently Viewed", or unrelated sidebars.
      3. PRICE FORMATTING IS CRITICAL: 
         - Extract ONLY the number and currency symbol (e.g., "10.50 €", "$15.00", "£9.99"). 
         - STRICTLY REMOVE any other text. Do NOT include "Price:", "From", "inc VAT", "/ea", or whitespace.
         - If no price is found, return an empty string for price.
      4. Do NOT split products by size/variant (like "Size 10", "Size 11"). Just extract the main product name.
      5. Output purely valid JSON matching the schema below.
      
      HTML Content:
      ${cleanHtml}
    `;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            products: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  price: { type: Type.STRING },
                },
                required: ["name"],
              },
            },
          },
        },
      },
    });

    const jsonText = response.text;
    if (!jsonText) return [];

    const data = JSON.parse(jsonText);
    return data.products || [];

  } catch (error) {
    console.error("Gemini Extraction Error:", error);
    throw new Error("Failed to parse website content with AI.");
  }
};