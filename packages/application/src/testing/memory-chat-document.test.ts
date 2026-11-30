import { chatDocumentContract } from './contracts/chat-document';
import { MemoryChatDocumentFactory } from './memory-chat-document';

chatDocumentContract(() => new MemoryChatDocumentFactory());
