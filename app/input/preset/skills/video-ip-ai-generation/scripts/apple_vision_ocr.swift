import AppKit
import Foundation
import Vision

struct Detection: Encodable {
    let text: String
    let confidence: Double
    let bbox: [Double]
}

struct FrameResult: Encodable {
    let path: String
    let status: String
    let detections: [Detection]
    let error: String?

    enum CodingKeys: String, CodingKey {
        case path, status, detections, error
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(path, forKey: .path)
        try container.encode(status, forKey: .status)
        try container.encode(detections, forKey: .detections)
        if let error {
            try container.encode(error, forKey: .error)
        } else {
            try container.encodeNil(forKey: .error)
        }
    }
}

struct Output: Encodable {
    let schema_version: String
    let results: [FrameResult]
}

func recognize(_ path: String) -> FrameResult {
    guard let image = NSImage(contentsOfFile: path),
          let data = image.tiffRepresentation,
          let bitmap = NSBitmapImageRep(data: data),
          let cgImage = bitmap.cgImage else {
        return FrameResult(path: path, status: "UNCERTAIN", detections: [], error: "IMAGE_DECODE_FAILED")
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    request.minimumTextHeight = 0.005

    do {
        try VNImageRequestHandler(cgImage: cgImage, options: [:]).perform([request])
        let observations = request.results ?? []
        var detections: [Detection] = []
        for observation in observations {
            guard let candidate = observation.topCandidates(1).first else { continue }
            let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if text.isEmpty { continue }
            let box = observation.boundingBox
            detections.append(Detection(
                text: text,
                confidence: Double(candidate.confidence),
                bbox: [Double(box.origin.x), Double(box.origin.y), Double(box.size.width), Double(box.size.height)]
            ))
        }
        detections.sort {
            if $0.bbox[1] != $1.bbox[1] { return $0.bbox[1] > $1.bbox[1] }
            if $0.bbox[0] != $1.bbox[0] { return $0.bbox[0] < $1.bbox[0] }
            return $0.text < $1.text
        }
        return FrameResult(path: path, status: "PASS", detections: detections, error: nil)
    } catch {
        return FrameResult(path: path, status: "UNCERTAIN", detections: [], error: "VISION_REQUEST_FAILED: \(error)")
    }
}

let paths = Array(CommandLine.arguments.dropFirst())
let output = Output(
    schema_version: "apple-vision-ocr-output.v1",
    results: paths.map(recognize)
)
let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys]
do {
    let data = try encoder.encode(output)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0a]))
} catch {
    FileHandle.standardError.write(Data("JSON_ENCODE_FAILED: \(error)\n".utf8))
    exit(2)
}
