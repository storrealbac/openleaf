import { chatDocumentContract } from './chat-document-contract';
import { MemoryChatDocumentFactory } from './memory-chat-document';

chatDocumentContract(() => new MemoryChatDocumentFactory());
