import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DocumentProcessingService } from './document-processing.service';
import { SuperlikersService } from '@superlikers/superlikers.service';
import { VeryfiService } from '@veryfi/veryfi.service';
import { ProcessDocumentDto } from '@veryfi/dtos/process-document.dto';
import { WebhookDto } from '@veryfi/dtos/webhook.dto';
import { handleHttpError } from '@shared/utils/http-error-handler';
import { validateData } from '@veryfi/utils/validateDocument';
import { getSaleBody } from '@superlikers/utils/process-products';
import { DeviceDataDto } from '@veryfi/dtos/device-data.dto';
import { ProcessDocumentByIdDto } from '@core/dtos/process-document-by-id.dto';
import { UploadAuditService } from '@shared/upload-audit/upload-audit.service';
import { ValidationError } from '@shared/utils/validation-error';

jest.mock('@shared/utils/http-error-handler', () => ({
  handleHttpError: jest.fn(),
}));

jest.mock('@veryfi/utils/validateDocument', () => ({
  validateData: jest.fn(),
}));

jest.mock('@superlikers/utils/process-products', () => ({
  getSaleBody: jest.fn(),
}));

describe('DocumentProcessingService', () => {
  let service: DocumentProcessingService;
  let superlikersService: SuperlikersService;
  let veryfiService: VeryfiService;
  let uploadAudit: { recordUpload: jest.Mock; recordOutcome: jest.Mock };

  beforeEach(async () => {
    uploadAudit = { recordUpload: jest.fn(), recordOutcome: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DocumentProcessingService,
        { provide: UploadAuditService, useValue: uploadAudit },
        {
          provide: SuperlikersService,
          useValue: {
            registerSale: jest.fn(),
          },
        },
        {
          provide: VeryfiService,
          useValue: {
            uploadDocument: jest.fn(),
            updateDocument: jest.fn(),
            addTagToDocument: jest.fn(),
            getDocument: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<DocumentProcessingService>(DocumentProcessingService);
    superlikersService = module.get<SuperlikersService>(SuperlikersService);
    veryfiService = module.get<VeryfiService>(VeryfiService);

    jest.clearAllMocks();
  });

  describe('processDocument', () => {
    const deviceDataMock: DeviceDataDto = {
      browser_fingerprint: {},
      uuid: '12345',
      source: 'mock-source',
      user_uuid: 'user123',
    };

    const processDocumentDto: ProcessDocumentDto = {
      deviceData: deviceDataMock,
      document: 'sampleDocument',
      campaign: 'testCampaign',
      uid: 'user123',
    };

    it('should process document successfully', async () => {
      const uploadResponse = {
        id: 1,
        tags: [],
        meta: { device_id: 'device-1', source: 'lens.web', fraud: { decision: 'Not Fraud' } },
      };
      (veryfiService.uploadDocument as jest.Mock).mockResolvedValue(uploadResponse);
      (veryfiService.updateDocument as jest.Mock).mockResolvedValue({});

      const dummySale = {
        campaign: processDocumentDto.campaign,
        uid: processDocumentDto.uid,
        ref: 'ref1',
        products: [],
      };
      (getSaleBody as jest.Mock).mockReturnValue(dummySale);

      const registerSaleResponse = { points: 10 };
      (superlikersService.registerSale as jest.Mock).mockResolvedValue(registerSaleResponse);

      (veryfiService.addTagToDocument as jest.Mock).mockResolvedValue({});

      const result = await service.processDocument(processDocumentDto, { ip: '203.0.113.7', userAgent: 'jest' });

      expect(uploadAudit.recordUpload).toHaveBeenCalledWith({
        documentId: 1,
        campaign: 'testCampaign',
        uid: 'user123',
        ip: '203.0.113.7',
        userAgent: 'jest',
        deviceId: 'device-1',
        source: 'lens.web',
        fraudDecision: 'Not Fraud',
      });
      expect(uploadAudit.recordOutcome).toHaveBeenCalledWith(1, { status: 'approved', points: 10, via: 'upload' });

      expect(veryfiService['uploadDocument']).toHaveBeenCalledWith({
        deviceData: processDocumentDto.deviceData,
        document: processDocumentDto.document,
        campaign: processDocumentDto.campaign,
      });

      expect(veryfiService['updateDocument']).toHaveBeenCalledWith({
        documentId: uploadResponse.id,
        campaign: processDocumentDto.campaign,
        data: { external_id: processDocumentDto.uid },
      });

      expect(validateData).toHaveBeenCalledWith(uploadResponse, processDocumentDto.campaign);

      expect(getSaleBody).toHaveBeenCalledWith('user123', uploadResponse, processDocumentDto.campaign);

      expect(superlikersService['registerSale']).toHaveBeenCalledWith(dummySale);

      expect(veryfiService['addTagToDocument']).toHaveBeenCalledWith({
        documentId: uploadResponse.id,
        campaign: processDocumentDto.campaign,
        tag: 'points:10',
      });

      expect(result).toEqual({ ok: true, message: 'La factura se subió correctamente.' });
    });

    it('should handle errors and call handleHttpError', async () => {
      const error = new Error('Test error');
      (veryfiService.uploadDocument as jest.Mock).mockRejectedValue(error);

      const result = await service.processDocument(processDocumentDto);
      expect(handleHttpError).toHaveBeenCalledWith(error);
      expect(result).toBeUndefined();
      expect(uploadAudit.recordUpload).not.toHaveBeenCalled();
      expect(uploadAudit.recordOutcome).not.toHaveBeenCalled();
    });

    it('records a rejected outcome with the ticket tags when validation fails', async () => {
      const uploadResponse = { id: 7, tags: [{ name: 'DUPLICATED' }, { name: 'REJECTED' }] };
      (veryfiService.uploadDocument as jest.Mock).mockResolvedValue(uploadResponse);
      (veryfiService.updateDocument as jest.Mock).mockResolvedValue({});
      const error = new ValidationError('Parece que esta factura ya ha sido registrada. Ref: 7');
      (validateData as jest.Mock).mockImplementationOnce(() => {
        throw error;
      });
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await service.processDocument(processDocumentDto);

      expect(uploadAudit.recordUpload).toHaveBeenCalledWith(expect.objectContaining({ documentId: 7 }));
      expect(uploadAudit.recordOutcome).toHaveBeenCalledWith(7, {
        status: 'rejected',
        reason: 'Parece que esta factura ya ha sido registrada. Ref: 7',
        tags: ['DUPLICATED', 'REJECTED'],
        via: 'upload',
      });
      expect(handleHttpError).toHaveBeenCalledWith(error);
    });
  });

  describe('processDocumentById', () => {
    const processDocumentByIdDto: ProcessDocumentByIdDto = {
      uid: 'user123',
      documentId: 123,
      campaign: 'testCampaign',
    };

    it('should process document successfully', async () => {
      const uploadResponse = { id: 1, tags: [] };
      (veryfiService.getDocument as jest.Mock).mockResolvedValue(uploadResponse);
      (veryfiService.updateDocument as jest.Mock).mockResolvedValue({});

      const dummySale = {
        campaign: processDocumentByIdDto.campaign,
        uid: processDocumentByIdDto.uid,
        ref: 'ref1',
        products: [],
      };
      (getSaleBody as jest.Mock).mockReturnValue(dummySale);

      const registerSaleResponse = { points: 10 };
      (superlikersService.registerSale as jest.Mock).mockResolvedValue(registerSaleResponse);

      (veryfiService.addTagToDocument as jest.Mock).mockResolvedValue({});

      const result = await service.processDocumentById(processDocumentByIdDto);

      expect(veryfiService['getDocument']).toHaveBeenCalledWith({
        documentId: processDocumentByIdDto.documentId,
        campaign: processDocumentByIdDto.campaign,
      });

      expect(veryfiService['updateDocument']).toHaveBeenCalledWith({
        documentId: uploadResponse.id,
        campaign: processDocumentByIdDto.campaign,
        data: { external_id: processDocumentByIdDto.uid },
      });

      expect(validateData).toHaveBeenCalledWith(uploadResponse, processDocumentByIdDto.campaign);

      expect(getSaleBody).toHaveBeenCalledWith('user123', uploadResponse, processDocumentByIdDto.campaign);

      expect(superlikersService['registerSale']).toHaveBeenCalledWith(dummySale);

      expect(veryfiService['addTagToDocument']).toHaveBeenCalledWith({
        documentId: uploadResponse.id,
        campaign: processDocumentByIdDto.campaign,
        tag: 'points:10',
      });

      expect(result).toEqual({ ok: true, message: 'La factura se subió correctamente.', points: 10, documentId: 123 });
    });

    it('should handle errors and call handleHttpError', async () => {
      const error = new Error('Test error');
      (veryfiService.getDocument as jest.Mock).mockRejectedValue(error);

      const result = await service.processDocumentById(processDocumentByIdDto);
      expect(handleHttpError).toHaveBeenCalledWith(error);
      expect(result).toBeUndefined();
    });
  });

  describe('webhook', () => {
    const webhookDto: WebhookDto = {
      event: 'someEvent',
      data: [
        { id: 1, changed_fields: [] },
        { id: 2, changed_fields: [] },
      ],
    };
    const campaign = 'testCampaign';

    it('should process webhook and return summary', async () => {
      const doc1 = { id: 1, tags: [{ name: 'APPROVED' }], external_id: 'user1' };
      const doc2 = { id: 2, tags: [{ name: 'REJECTED' }], external_id: 'user2' };
      (veryfiService.getDocument as jest.Mock).mockResolvedValueOnce(doc1);
      (veryfiService.getDocument as jest.Mock).mockResolvedValueOnce(doc2);

      const dummySale = { campaign, uid: 'user1', ref: 'ref1', products: [] };
      (getSaleBody as jest.Mock).mockReturnValue(dummySale);
      (superlikersService.registerSale as jest.Mock).mockResolvedValue({ points: 5 });
      (veryfiService.addTagToDocument as jest.Mock).mockResolvedValue({});

      const result = await service.webhook(campaign, webhookDto);

      expect(veryfiService['getDocument']).toHaveBeenCalledTimes(2);
      expect(superlikersService['registerSale']).toHaveBeenCalledTimes(1);
      expect(veryfiService['addTagToDocument']).toHaveBeenCalledTimes(1);
      expect(uploadAudit.recordOutcome).toHaveBeenCalledWith(1, { status: 'approved', points: 5, via: 'webhook' });

      expect(result).toEqual({
        ok: true,
        message: 'Webhook processed successfully',
        summary: [
          {
            state: 'fulfilled',
            error: '',
            document: doc1.id,
            uid: doc1.external_id,
          },
        ],
      });
    });

    it('should handle errors in webhook and call handleHttpError', async () => {
      const error = new Error('Webhook error');
      (veryfiService.getDocument as jest.Mock).mockRejectedValue(error);

      const result = await service.webhook(campaign, webhookDto);
      expect(handleHttpError).toHaveBeenCalledWith(error);
      expect(result).toBeUndefined();
    });
  });

  describe('line item logging', () => {
    const campaign = 'sz';
    const webhookDto: WebhookDto = { event: 'document.updated', data: [{ id: 527672313, changed_fields: ['tags'] }] };
    let warn: jest.SpyInstance;

    const mockApprovedDocument = (lineItems: Record<string, unknown>[]) => {
      const document = {
        id: 527672313,
        tags: [{ name: 'APPROVED' }],
        external_id: 'Maria2410',
        total: 289,
        line_items: lineItems,
      };
      (veryfiService.getDocument as jest.Mock).mockResolvedValue(document);
      (superlikersService.registerSale as jest.Mock).mockResolvedValue({ points: 289 });
      (veryfiService.addTagToDocument as jest.Mock).mockResolvedValue({});
    };

    beforeEach(() => {
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      jest.spyOn(Logger.prototype, 'log').mockImplementation();
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
    });

    afterEach(() => jest.restoreAllMocks());

    it('logs line items when no product qualifies, and still calls Superlikers', async () => {
      mockApprovedDocument([{ description: 'TENA PANTS M', total: null, quantity: 1, tags: ['PRODUCT_FOUND'] }]);
      (getSaleBody as jest.Mock).mockReturnValue({ campaign, uid: 'Maria2410', ref: '527672313', products: [] });

      await service.webhook(campaign, webhookDto);

      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'sale_no_products',
          documentId: 527672313,
          lineItemsCount: 1,
          lineItems: [expect.objectContaining({ description: 'TENA PANTS M', total: null, tags: ['PRODUCT_FOUND'] })],
        }),
      );
      expect(superlikersService['registerSale']).toHaveBeenCalled();
    });

    it('logs PRODUCT_FOUND lines dropped for having no price', async () => {
      mockApprovedDocument([
        { description: 'TENA SLIP G', total: 289, quantity: 1, tags: ['PRODUCT_FOUND'] },
        { description: 'TENA PANTS M', total: 0, quantity: 1, tags: ['PRODUCT_FOUND'] },
        { description: 'LECHE', total: 30, quantity: 1, tags: [] },
      ]);
      (getSaleBody as jest.Mock).mockReturnValue({
        campaign,
        uid: 'Maria2410',
        ref: '527672313',
        products: [{ ref: 'TENA SLIP G', price: 289, quantity: 1 }],
      });

      await service.webhook(campaign, webhookDto);

      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'sale_products_without_price',
          lineItems: [expect.objectContaining({ description: 'TENA PANTS M', total: 0 })],
        }),
      );
      expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'sale_no_products' }));
    });

    it('does not warn when every PRODUCT_FOUND line has a price', async () => {
      mockApprovedDocument([{ description: 'TENA SLIP G', total: 289, quantity: 1, tags: ['PRODUCT_FOUND'] }]);
      (getSaleBody as jest.Mock).mockReturnValue({
        campaign,
        uid: 'Maria2410',
        ref: '527672313',
        products: [{ ref: 'TENA SLIP G', price: 289, quantity: 1 }],
      });

      await service.webhook(campaign, webhookDto);

      expect(warn).not.toHaveBeenCalled();
    });
  });
});
