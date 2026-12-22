import { ProcessDocumentByIdDto } from '@core/dtos/process-document-by-id.dto';
import { ProcessDocumentSaleDto } from '@core/dtos/process-document-sale.dto';
import { VeryfiProduct, VeryfiReceipt } from '@core/interfaces/veryfi.interfaces';
import { Injectable, Logger } from '@nestjs/common';

import { handleHttpError } from '@shared/utils/http-error-handler';
import { maskUid } from '@shared/utils/mask-uid';
import { ValidationError } from '@shared/utils/validation-error';
import { UploadAuditService } from '@shared/upload-audit/upload-audit.service';
import { SuperlikersService } from '@superlikers/superlikers.service';
import { getSaleBody } from '@superlikers/utils/process-products';
import { ProcessDocumentDto } from '@veryfi/dtos/process-document.dto';
import { WebhookDto } from '@veryfi/dtos/webhook.dto';
import { validateData } from '@veryfi/utils/validateDocument';
import { VeryfiService } from '@veryfi/veryfi.service';

/** Who sent the upload, for the logs. */
export interface UploadClient {
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class DocumentProcessingService {
  private readonly logger = new Logger(DocumentProcessingService.name);

  constructor(
    private readonly superlikersService: SuperlikersService,
    private readonly veryfiService: VeryfiService,
    private readonly uploadAudit: UploadAuditService,
  ) {}

  async processDocument(processDocumentDto: ProcessDocumentDto, client: UploadClient = {}) {
    const { deviceData, document, campaign, uid } = processDocumentDto;
    let uploaded: VeryfiReceipt | undefined;

    try {
      // Upload document
      uploaded = await this.veryfiService.uploadDocument({ deviceData, document, campaign });
      const { id, meta } = uploaded;
      const details = {
        ip: client.ip,
        userAgent: client.userAgent,
        deviceId: meta?.device_id,
        source: meta?.source,
        fraudDecision: (meta?.fraud as { decision?: string } | undefined)?.decision,
      };
      this.logger.log({ event: 'document_uploaded', documentId: id, uid: maskUid(uid), campaign, ...details });
      await this.uploadAudit.recordUpload({ documentId: id, campaign, uid, ...details });

      // Update document with uid
      const notesData = { external_id: uid };
      await this.veryfiService.updateDocument({ documentId: id, campaign, data: notesData });

      // Validate tags
      this.validate(uploaded, campaign, uid);

      // Get sale information and register it in Superlikers
      const points = await this.processApprovedDocument(uid, uploaded, campaign);
      await this.uploadAudit.recordOutcome(id, { status: 'approved', points, via: 'upload' });

      return { ok: true, message: 'La factura se subió correctamente.' };
    } catch (err) {
      if (uploaded) {
        await this.uploadAudit.recordOutcome(uploaded.id, {
          status: err instanceof ValidationError ? 'rejected' : 'error',
          reason: (err as Error)?.message,
          tags: uploaded.tags?.map((tag) => tag.name),
          via: 'upload',
        });
      }
      handleHttpError(err);
    }
  }

  async processDocumentById(processDocumentByIdDto: ProcessDocumentByIdDto) {
    try {
      const { uid, documentId, campaign } = processDocumentByIdDto;

      const document = await this.veryfiService.getDocument({ documentId, campaign });

      // Update document with uid
      const notesData = { external_id: uid };
      await this.veryfiService.updateDocument({ documentId: document.id, campaign, data: notesData });

      // Validate tags
      this.validate(document, campaign, uid);

      // Get sale information and register it in Superlikers
      const points = await this.processApprovedDocument(uid, document, campaign);
      return { ok: true, message: 'La factura se subió correctamente.', points, documentId };
    } catch (err) {
      handleHttpError(err);
    }
  }

  async processDocumentSale(processDocumentSaleDto: ProcessDocumentSaleDto) {
    try {
      const { uid, document, campaign } = processDocumentSaleDto;

      // Update document with uid
      const notesData = { external_id: uid };
      await this.veryfiService.updateDocument({ documentId: document.id, campaign, data: notesData });

      // Validate tags
      this.validate(document, campaign, uid);

      // Get sale information and register it in Superlikers
      await this.processApprovedDocument(uid, document, campaign);

      return { ok: true, message: 'La factura se subió correctamente.' };
    } catch (err) {
      handleHttpError(err);
    }
  }

  async webhook(campaign: string, webhookDto: WebhookDto) {
    this.logger.log({
      event: 'webhook_received',
      campaign,
      veryfiEvent: webhookDto.event,
      documents: webhookDto.data.map((item) => ({ documentId: item.id, changedFields: item.changed_fields })),
    });

    try {
      const documentPromises = webhookDto.data.map((item) =>
        this.veryfiService.getDocument({ campaign, documentId: item.id }).catch((err: unknown) => {
          this.logger.error({
            event: 'webhook_get_document_failed',
            campaign,
            documentId: item.id,
            message: (err as Error)?.message,
          });
          throw err;
        }),
      );

      const documentsResponses = await Promise.all(documentPromises);
      const documents = documentsResponses.filter((document) => document.tags.some((tag) => tag.name === 'APPROVED'));

      const skipped = documentsResponses.filter((document) => !documents.includes(document));
      if (skipped.length) {
        this.logger.log({
          event: 'webhook_skipped_not_approved',
          campaign,
          documents: skipped.map((document) => ({
            documentId: document.id,
            tags: document.tags.map((tag) => tag.name),
          })),
        });
      }

      // Process each approved document using Promise.allSettled
      const results = await Promise.allSettled(
        documents.map(async (document) => {
          const uid = document.external_id!;
          const points = await this.processApprovedDocument(uid, document, campaign);
          await this.uploadAudit.recordOutcome(document.id, { status: 'approved', points, via: 'webhook' });
          return points;
        }),
      );

      const summary = results.map((result, index) => {
        const error = result.status === 'rejected' ? (result.reason as Error).message : '';
        const document = documents[index].id;
        const uid = documents[index].external_id;

        return {
          state: result.status,
          error,
          document,
          uid,
        };
      });

      const failed = summary.filter((item) => item.state === 'rejected');
      const logEntry = {
        event: 'webhook_processed',
        campaign,
        received: webhookDto.data.length,
        approved: documents.length,
        failed: failed.length,
        summary: summary.map((item) => ({ ...item, uid: maskUid(item.uid) })),
      };
      if (failed.length) this.logger.error(logEntry);
      else this.logger.log(logEntry);

      return {
        ok: true,
        message: 'Webhook processed successfully',
        summary,
      };
    } catch (err) {
      handleHttpError(err);
    }
  }

  /**
   * Processes an approved document:
   * - Extracts sale details
   * - Registers the sale in Superlikers
   * - Adds points tag in Veryfi
   */
  private async processApprovedDocument(uid: string, document: VeryfiReceipt, campaign: string) {
    const context = { documentId: document.id, uid: maskUid(uid), campaign };
    let saleRegistered = false;

    try {
      if (!uid) this.logger.warn({ event: 'sale_missing_uid', ...context });

      const sale = getSaleBody(uid, document, campaign);
      this.logger.log({
        event: 'sale_sending',
        ...context,
        products: sale.products?.length ?? 0,
        discount: sale.discount,
        total: document.total,
      });
      this.logLineItemIssues(document, context, sale.products?.length ?? 0);

      const saleResponse = await this.superlikersService.registerSale(sale);
      saleRegistered = true;

      // Add points tag to document
      const points = saleResponse?.points ?? 0;
      if (!saleResponse) {
        this.logger.warn({ event: 'sale_without_invoice', ...context, message: 'Superlikers no devolvió invoice' });
      } else {
        this.logger.log({ event: 'sale_registered', ...context, points });
      }

      const tag = `points:${points}`;
      await this.veryfiService.addTagToDocument({ documentId: document.id, campaign, tag });

      return points;
    } catch (err) {
      this.logger.error(
        {
          event: saleRegistered ? 'points_tag_failed' : 'sale_failed',
          ...context,
          message: (err as Error)?.message,
        },
        (err as Error)?.stack,
      );
      handleHttpError(err);
    }
  }

  /**
   * Logs a summary of the ticket's line items when products were left out of the sale:
   * - sale_no_products: no line qualified (needs PRODUCT_FOUND and total > 0)
   * - sale_products_without_price: some PRODUCT_FOUND lines were dropped for having no total
   */
  private logLineItemIssues(document: VeryfiReceipt, context: Record<string, unknown>, productsCount: number) {
    const lineItems = document.line_items ?? [];
    const summarize = (items: VeryfiProduct[]) =>
      items.slice(0, 30).map((item) => ({
        description: item.description?.slice(0, 80),
        total: item.total,
        price: item.price,
        quantity: item.quantity,
        tags: item.tags,
      }));

    if (productsCount === 0) {
      this.logger.warn({
        event: 'sale_no_products',
        ...context,
        tags: document.tags?.map((tag) => tag.name),
        lineItemsCount: lineItems.length,
        lineItems: summarize(lineItems),
      });
      return;
    }

    const withoutPrice = lineItems.filter((item) => item.tags?.includes('PRODUCT_FOUND') && !item.total);
    if (withoutPrice.length) {
      this.logger.warn({ event: 'sale_products_without_price', ...context, lineItems: summarize(withoutPrice) });
    }
  }

  /** Runs tag validation and logs which blocking tag rejected the ticket. */
  private validate(document: VeryfiReceipt, campaign: string, uid: string) {
    try {
      validateData(document, campaign);
    } catch (err) {
      this.logger.warn({
        event: 'document_rejected',
        documentId: document.id,
        uid: maskUid(uid),
        campaign,
        tags: document.tags?.map((tag) => tag.name),
        message: (err as Error)?.message,
      });
      throw err;
    }
  }
}
