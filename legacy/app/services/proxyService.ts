/**
 * Fetches the HTML content of a URL using multiple CORS proxies to ensure reliability.
 */
export const fetchUrlContent = async (url: string): Promise<string> => {
  const errors: string[] = [];

  // Strategy 1: CorsProxy.io (Direct HTML)
  // Often the fastest and handles standard HTML well.
  try {
    const encodedUrl = encodeURIComponent(url);
    const proxyUrl = `https://corsproxy.io/?${encodedUrl}`;
    
    const response = await fetch(proxyUrl);
    if (!response.ok) throw new Error(`Status ${response.status}`);
    
    const text = await response.text();
    if (!text || text.length < 50) throw new Error("Returned empty or invalid content");
    
    return text;
  } catch (error: any) {
    console.warn("Proxy 1 (CorsProxy) failed:", error.message);
    errors.push(`CorsProxy: ${error.message}`);
  }

  // Strategy 2: AllOrigins (Returns JSON with contents field)
  // Reliable but sometimes has caching issues.
  try {
    const encodedUrl = encodeURIComponent(url);
    // Added timestamp to prevent caching
    const proxyUrl = `https://api.allorigins.win/get?url=${encodedUrl}&t=${Date.now()}`;
    
    const response = await fetch(proxyUrl);
    if (!response.ok) throw new Error(`Status ${response.status}`);
    
    const data = await response.json();
    if (!data.contents) throw new Error("Returned no content field");
    
    return data.contents;
  } catch (error: any) {
    console.warn("Proxy 2 (AllOrigins) failed:", error.message);
    errors.push(`AllOrigins: ${error.message}`);
  }

  // Strategy 3: CodeTabs (Fallback)
  try {
    const encodedUrl = encodeURIComponent(url);
    const proxyUrl = `https://api.codetabs.com/v1/proxy?quest=${encodedUrl}`;
    
    const response = await fetch(proxyUrl);
    if (!response.ok) throw new Error(`Status ${response.status}`);
    
    const text = await response.text();
    if (!text || text.length < 50) throw new Error("Returned empty or invalid content");
    
    return text;
  } catch (error: any) {
    console.warn("Proxy 3 (CodeTabs) failed:", error.message);
    errors.push(`CodeTabs: ${error.message}`);
  }

  // Strategy 4: ThingProxy (Fallback)
  try {
    const encodedUrl = encodeURIComponent(url);
    const proxyUrl = `https://thingproxy.freeboard.io/fetch/${encodedUrl}`;
    
    const response = await fetch(proxyUrl);
    if (!response.ok) throw new Error(`Status ${response.status}`);
    
    const text = await response.text();
    if (!text || text.length < 50) throw new Error("Returned empty or invalid content");
    
    return text;
  } catch (error: any) {
    console.warn("Proxy 4 (ThingProxy) failed:", error.message);
    errors.push(`ThingProxy: ${error.message}`);
  }

  throw new Error(`Unable to reach site. Tried 4 proxies. Last error: ${errors[errors.length - 1]}`);
};