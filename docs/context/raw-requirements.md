# Raw Project Requirements

> Immutable archive of raw, unstructured project requirements captured during Phase 2 (`/agentic-context`).
> Append new timestamped sections below; never delete or overwrite prior entries.

<!-- Example:
## Raw Input — YYYY-MM-DD HH:MM UTC

Paste or write your raw project vision, problems, features, preferred stack, and constraints here...
-->


## Raw Input — 2026-12-01 14:26 UTC

# Project Goal: Build a Facebook-Like Social Media Platform

## 1. Project Overview

Build a Facebook-like social media platform that replicates Facebook's core features and user experience. The application should provide a complete social networking experience, including a newsfeed, posts, comments, reactions, friendships, followers, messaging, notifications, and user profiles.

The goal is to build a functional, secure, maintainable, and production-ready social media application without unnecessary complexity or overengineering.

## 2. Core Features and Functional Requirements

### 2.1 Newsfeed and Posts

Implement a newsfeed where authenticated users can view posts from other users.

Users should be able to:
- Create posts.
- Edit and delete their own posts.
- Like and unlike posts.
- Share posts.
- View posts from friends and followed users.
- Upload images when creating posts.
- View post details, including reactions and comments.

### 2.2 Comments and Nested Replies

Implement a complete commenting system.

Users should be able to:
- Comment on posts.
- Reply to existing comments (nested comments).
- Like and unlike comments.
- Edit and delete their own comments.
- View nested comment threads.

**Reply Management:**

Comment authors must have the authority to disable or enable replies on their own comments. When replies are disabled, other users must not be able to reply to that specific comment.

Ensure that this restriction is enforced on both the frontend and backend, not just through UI controls.

### 2.3 User Profiles

Every registered user should have a dedicated profile page.

Users should be able to:
- View other users' profiles.
- Edit their own profile information.
- Upload and update their profile pictures.
- View their posts and basic profile information.
- Manage their social connections.

### 2.4 Friends and Following System

Implement both a friendship system and a following system.

**Friends:**
- Send friend requests.
- Accept or reject friend requests.
- Remove existing friends.
- View their friends list.

**Following:**
- Follow other users.
- Unfollow users.
- View their followers and following lists.

Keep the friendship and following relationships separate, since they serve different purposes.

### 2.5 Messaging System

Build a basic Messenger-like messaging module with real-time communication.

Features should include:
- Direct messaging between users.
- Real-time message delivery.
- Conversation history.
- Group chat creation.
- Group chat messaging.
- Basic group chat management.

**Important limitation:** Messaging will be text-based only for the initial version. Do not implement image, video, document, or other file attachments in conversations.

Ensure that messages are delivered and displayed in real time without requiring users to refresh the page.

### 2.6 Notifications

Implement an in-app notification system.

Users should receive notifications when:
- Someone likes their post.
- Someone comments on their post.
- Someone interacts with their content through supported social actions.

Notifications should update in real time whenever possible.

Include functionality for viewing notifications and tracking read and unread states.

### 2.7 Account Management

Users should be able to:
- Edit their account information.
- Manage their profile.
- Delete their own accounts.

Account deletion must be handled securely and should properly clean up or anonymize associated data according to the application's data retention rules.

### 2.8 Image Uploads

Image uploads should be supported in the following areas only:

- Post images.
- User profile pictures.

Use Cloudinary for image storage and delivery.

Validate uploaded files on the server, including file types, file sizes, and other relevant security restrictions.

### 2.9 Theme Support

Implement both:
- Light Mode.
- Dark Mode.

Users should be able to switch between themes, and their selected preference should persist across sessions.

### 2.10 Responsive and Mobile-First Design

The application must follow a mobile-first design approach.

Do not simply scale down the desktop interface for mobile devices.

Create appropriate layouts for both mobile and desktop experiences.

**Mobile:**
- Mobile-friendly navigation.
- Optimized newsfeed layout.
- Touch-friendly buttons and interactions.
- Properly structured profile and messaging interfaces.
- Responsive menus and dialogs.

**Desktop:**
- Desktop-optimized navigation and sidebar layouts.
- Properly spaced newsfeed and content sections.
- Desktop-friendly messaging interface.
- Efficient use of available screen space.

The mobile and desktop interfaces should feel natural for their respective devices while maintaining consistent functionality and branding.

### 2.11 SEO Optimization

The application should follow SEO best practices.

Implement:
- Proper page metadata and dynamic page titles.
- Appropriate meta descriptions.
- Open Graph metadata for social sharing.
- Semantic HTML.
- Search engine-friendly URLs.
- Sitemap and robots.txt where applicable.
- Proper indexing and canonical URL handling.
- Server-side rendering or static generation where appropriate.

Publicly accessible profile pages and content should be structured to support search engine indexing, while private user information and authenticated-only content must never be exposed to search engines.

## 3. Technology Stack

Use the latest stable versions available at the time of implementation.

| Technology | Purpose |
|---|---|
| Next.js | Full-stack application framework |
| React | UI development |
| Tailwind CSS | Styling and responsive layouts |
| shadcn/ui | Reusable UI components |
| Zod | Schema validation |
| PostgreSQL | Primary relational database |
| Neon PostgreSQL | Production database hosting |
| pgAdmin | Local PostgreSQL database management |
| Cloudinary | Image storage and delivery |
| Redis | Caching and other appropriate performance-related use cases |

Ensure that all technologies are properly integrated and follow their recommended implementation practices.

## 4. Code Quality and Engineering Standards

Follow these rules throughout the development process.

### 4.1 Readability and Maintainability

- Write clean, readable, and easy-to-understand code.
- Use descriptive variable, function, and component names.
- Keep functions focused on a single responsibility.
- Avoid unnecessarily complicated logic.
- Follow consistent coding conventions.
- Organize files and directories according to their responsibilities.

### 4.2 Reusability and DRY Principles

Avoid redundant implementations.

Whenever a specific functionality or logic is repeatedly used, extract it into an appropriate reusable function, hook, utility, service, or component.

However, do not introduce abstractions unnecessarily. Reusability should improve maintainability rather than make the code harder to understand.

### 4.3 Code Comments and Documentation

Add meaningful comments where necessary, particularly for:
- Complex business logic.
- Non-obvious implementation decisions.
- Important validation rules.
- Security-sensitive operations.
- Logic that may be difficult for another developer to understand.

Do not add comments that simply repeat what the code already communicates.

### 4.4 Testing Requirements

Testing is mandatory.

Before considering a feature or development phase complete:
- Test the implemented functionality.
- Verify expected behavior.
- Test important edge cases.
- Validate error handling.
- Check authorization and access restrictions.
- Run relevant automated tests.
- Perform regression testing to ensure existing features remain functional.

Do not consider a feature complete just because it works on the happy path.

## 5. Git Branching Strategy and Development Workflow

Use a structured Git branching strategy to maintain a clean and controlled development workflow.

The project will use the following branches:

- `main` – Production-ready code.
- `development` – Integration branch for completed features and fixes.
- `feature/*` – New feature development.
- `fix/*` – Bug fixes and issue resolution.

### 5.1 Feature Branches

Every feature or development phase must have its own dedicated feature branch.

Naming convention:

`feature/feature-name`

Examples:
- `feature/user-authentication`
- `feature/newsfeed`
- `feature/comment-system`
- `feature/messaging`
- `feature/notifications`

### 5.2 Fix Branches

Create a separate branch whenever a bug or existing functionality needs to be fixed.

Naming convention:

`fix/fix-name`

Examples:
- `fix/comment-reply-validation`
- `fix/message-delivery`
- `fix/profile-image-upload`

### 5.3 Branching and Merging Rules

Follow these rules strictly:

1. Never implement new features directly on `main` or `development`.
2. Always create a dedicated feature or fix branch before starting implementation.
3. Once implementation and testing are complete, provide a summary of the changes.
4. Do not automatically merge feature or fix branches into `development`.
5. I will personally decide when a branch is ready to be merged into `development`.
6. Production merges from `development` into `main` must also be performed manually by me.
7. Never merge, push production changes, or perform other branch integration operations without my explicit authorization.

**Important:** The AI coding agent must never independently decide to merge branches into `development` or `main`. All integration and production deployment decisions remain under my control.

You may recommend improvements to the branching strategy when appropriate, provided the workflow remains under my control.

## 6. Security Requirements

Security is a major priority.

Implement all applicable security best practices and recommended production-level security measures throughout the application.

Do not treat security as a separate phase that can be postponed until the end.

Consider security requirements during architecture, database design, API implementation, authentication, authorization, file uploads, messaging, and deployment.

At a minimum, evaluate and implement the following:

### Authentication and Authorization
- Secure authentication and session management.
- Proper password hashing using an established password-hashing algorithm.
- Secure cookie configuration.
- Protection against session hijacking and session fixation.
- Proper authorization and ownership checks.
- Protection against privilege escalation.
- Secure account deletion and session invalidation.

### Input Validation and Data Protection
- Server-side validation using Zod.
- Proper sanitization and safe output rendering.
- Protection against SQL injection.
- Protection against Cross-Site Scripting (XSS).
- Protection against Cross-Site Request Forgery (CSRF), where applicable.
- Safe handling of user-generated content.

### API and Application Security
- Rate limiting for sensitive endpoints.
- Request size limits.
- Secure HTTP headers.
- Appropriate CORS configuration.
- Protection against brute-force attacks.
- Protection against unauthorized resource access.
- Secure error handling without exposing sensitive internal information.

### File Upload Security
- Strict image MIME type and file signature validation.
- File size restrictions.
- Safe image processing and delivery.
- Protection against malicious file uploads.
- Secure Cloudinary configuration.
- Never expose private API secrets or credentials to the client.

### Database and Infrastructure Security
- Secure environment variable management.
- Proper database connection handling.
- Least-privilege database access.
- Secure Redis configuration.
- Protection against sensitive data exposure.
- Appropriate logging and monitoring.
- Secure production configuration.

These are baseline requirements, not an exhaustive list. Identify and implement additional security measures whenever the architecture or functionality requires them.

Do not introduce unnecessary security dependencies or complicated implementations without a clear justification.

## 7. General Development Principles

Follow these principles throughout the project:

1. **Simplicity first:** Avoid overengineering and unnecessary abstractions.
2. **Maintainability:** Prioritize code that is easy to understand, modify, and extend.
3. **Reusability:** Eliminate genuine code duplication through appropriate abstractions.
4. **Security by design:** Consider security at every stage of development.
5. **Performance:** Avoid unnecessary database queries, inefficient rendering, and excessive network requests.
6. **Consistency:** Maintain consistent UI patterns, architecture, naming conventions, and coding standards.
7. **Testing:** Verify functionality before considering any implementation complete.
8. **Incremental development:** Implement the application in manageable features and phases rather than building everything at once.
9. **Controlled Git workflow:** Never merge branches or deploy to production without my explicit approval.

## 8. Expected Development Approach

Before implementing the application, analyze the project requirements and establish a clear development plan.

Do not immediately start coding without understanding the overall requirements.

The expected workflow is:

1. Analyze the complete project requirements.
2. Identify the core modules and their dependencies.
3. Propose an appropriate application architecture.
4. Design the database schema and relationships.
5. Establish project conventions and folder structure.
6. Define authentication, authorization, and security strategies.
7. Break down development into manageable features and phases.
8. Implement each feature using its own Git branch.
9. Test each implementation before marking it complete.
10. Provide implementation summaries and wait for my approval before merging.

Keep the implementation practical and aligned with the actual requirements. Do not build features that are outside the defined scope unless I explicitly approve them.

**Final Objective:** Deliver a modern, responsive, secure, and maintainable Facebook-like social media platform with all the core functionality described above, following professional full-stack development practices and a controlled, test-driven development workflow.
