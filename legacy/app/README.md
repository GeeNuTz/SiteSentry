# SiteSentry AI

Monitor e-commerce sites for changes using AI. Get notifications on your phone or computer when products are added, removed, or prices change.

## Phone Notifications

To get notifications on your phone:
1.  Open the App Settings.
2.  Follow the instructions to add a **Discord Webhook URL**.
3.  Install the **Discord App** on your Android or iOS device.
4.  You will receive push notifications from Discord whenever SiteSentry detects a change.

## How to Run on Windows (Source Code Method)

You can run this application on your Windows computer by downloading the source code and using Node.js.

**Step 1: Install Node.js**
Download and install the latest "LTS" version of Node.js from the official Node.js website.

**Step 2: Prepare the Folder**
Create a new folder on your computer (e.g., in Documents/SiteSentry). Place all the project files into this folder.

**Step 3: Install Dependencies**
Open your "Command Prompt" or "PowerShell".
Navigate to your folder using the `cd` command:
`cd Documents\SiteSentry`
Run the following command to download the necessary libraries:
`npm install`

**Step 4: Add your API Key**
Create a file named `.env` in the folder.
Open it with Notepad and paste your Google Gemini API key like this:
`API_KEY=your_key_here`
Save the file.

**Step 5: Run the App**
In the Command Prompt, type:
`npm run dev`
It will show a local address (e.g., http://localhost:5173). Open this address in your web browser (Chrome or Edge recommended).

## How to Update to a New Version

If you receive a new version of the code, follow these steps to update without losing your settings:

1.  **Stop the App**: Press `Ctrl + C` in your terminal window.
2.  **Backup**: Create a copy of your project folder just in case.
3.  **Replace Files**: Copy the new files and paste them into your project folder, replacing the old ones.
    *   **CRITICAL**: Do NOT delete or overwrite your `.env` file. It contains your API key.
4.  **Update Libraries**: Run `npm install` in the terminal to ensure all new tools are installed.
5.  **Restart**: Run `npm run dev` to start the new version.

## Data Persistence Note
Your monitors and logs are saved in your **Browser's Local Storage**, not in the project folder.
*   Updating the files will **NOT** delete your monitors.
*   Clearing your browser history/cookies **WILL** delete your monitors.

## How to Install as a Standalone App (Windows & Android)

You do not need to build complex executable files to have a standalone app experience. This project is a Progressive Web App (PWA).

**On Windows:**
1.  Follow the "How to Run" steps above to start the server.
2.  Open the app in **Google Chrome** or **Microsoft Edge**.
3.  Look for an "Install" icon in the address bar (usually on the right side), OR click the three-dot menu -> "Save and Share" -> "Install SiteSentry AI".
4.  This will create a desktop shortcut and launch the app in its own standalone window, behaving exactly like a native Windows application.

**On Android:**
1.  Ensure your computer and Android phone are on the same Wi-Fi.
2.  Find your computer's local IP address (run `ipconfig` in Command Prompt).
3.  On your Android phone, open Chrome and visit `http://YOUR_COMPUTER_IP:5173`.
4.  Tap the three-dot menu in Chrome -> "Add to Home Screen" or "Install App".
5.  This installs SiteSentry AI as a standalone app on your phone. Note: The computer must stay on for the monitoring to work.