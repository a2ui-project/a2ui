// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/// Checks the IP address forms of a URL host.
///
/// URL parsers disagree on IPv4 hosts that aren't in dotted-decimal form: browsers read `127.1`,
/// `0x7f.0.0.1`, `0177.0.0.1`, and `2130706433` all as `127.0.0.1`, and treat other hosts ending
/// in a number (`256.0.0.1`, `1.2.3.4.5`, `foo.0x10`) as invalid. The baseline accepts only the
/// dotted-decimal form. IPv6 addresses are parsed and written in one form, so `[0:0::1]` and
/// `[::1]` compare equal.
enum IPAddressHost {
  /// Whether a host is allowed as far as numbers go: either its last label isn't a number, or
  /// the whole host is a dotted-decimal IPv4 address (four parts from 0 to 255 without leading
  /// zeros, such as `127.0.0.1`).
  ///
  /// A label is a number when it is ASCII digits, or `0x` (or `0X`) followed by hexadecimal
  /// digits.
  ///
  /// - Parameter host: The host bytes, without a trailing dot.
  static func hasAllowedNumericForm(_ host: ArraySlice<UInt8>) -> Bool {
    let labels = host.split(separator: UInt8(ascii: "."), omittingEmptySubsequences: false)
    guard let last = labels.last, isNumber(last) else { return true }
    return isDottedDecimalIPv4(host)
  }

  /// Whether a host is a dotted-decimal IPv4 address: four parts from 0 to 255 without leading
  /// zeros.
  static func isDottedDecimalIPv4(_ host: ArraySlice<UInt8>) -> Bool {
    let labels = host.split(separator: UInt8(ascii: "."), omittingEmptySubsequences: false)
    return labels.count == 4 && labels.allSatisfy(isIPv4Octet)
  }

  /// Whether a label is a decimal number, or a hexadecimal one written with `0x`.
  private static func isNumber(_ label: ArraySlice<UInt8>) -> Bool {
    guard !label.isEmpty else { return false }
    if label.allSatisfy(isDecimalDigit) {
      return true
    }
    let prefix = label.prefix(2)
    guard prefix.first == UInt8(ascii: "0"),
      prefix.last == UInt8(ascii: "x") || prefix.last == UInt8(ascii: "X")
    else {
      return false
    }
    return label.dropFirst(2).allSatisfy { digitValue($0) != nil }
  }

  /// Whether a label is a number from 0 to 255 in decimal, without leading zeros.
  private static func isIPv4Octet(_ label: ArraySlice<UInt8>) -> Bool {
    guard (1...3).contains(label.count), label.allSatisfy(isDecimalDigit) else { return false }
    if label.count > 1, label.first == UInt8(ascii: "0") {
      return false
    }
    return label.reduce(0) { $0 * 10 + Int($1 - UInt8(ascii: "0")) } <= 255
  }

  /// Parses the text between the brackets of an IPv6 host with the WHATWG IPv6 parser.
  ///
  /// - Returns: The address in the WHATWG serialization (lowercase, no leading zeros, the
  ///   first longest run of two or more zero pieces written `::`, an embedded IPv4 address
  ///   written as hexadecimal pieces), or `nil` if it isn't a valid address.
  static func ipv6(_ input: ArraySlice<UInt8>) -> String? {
    guard let pieces = ipv6Pieces(Array(input)) else { return nil }
    return serializeIPv6(pieces)
  }

  private static func ipv6Pieces(_ input: [UInt8]) -> [UInt16]? {
    var pieces = [UInt16](repeating: 0, count: 8)
    var pieceIndex = 0
    var compress: Int?
    var pointer = 0
    func byte(at index: Int) -> UInt8? {
      index < input.count ? input[index] : nil
    }
    let colon = UInt8(ascii: ":")
    let dot = UInt8(ascii: ".")

    if byte(at: pointer) == colon {
      guard byte(at: pointer + 1) == colon else { return nil }
      pointer += 2
      pieceIndex += 1
      compress = pieceIndex
    }
    while let current = byte(at: pointer) {
      guard pieceIndex < 8 else { return nil }
      if current == colon {
        guard compress == nil else { return nil }
        pointer += 1
        pieceIndex += 1
        compress = pieceIndex
        continue
      }
      var value: UInt32 = 0
      var length = 0
      while length < 4, let next = byte(at: pointer), let digit = digitValue(next), digit < 16 {
        value = value * 16 + UInt32(digit)
        pointer += 1
        length += 1
      }
      if byte(at: pointer) == dot {
        guard length > 0, pieceIndex <= 6 else { return nil }
        pointer -= length
        var numbersSeen = 0
        while let next = byte(at: pointer) {
          if numbersSeen > 0 {
            guard next == dot, numbersSeen < 4 else { return nil }
            pointer += 1
          }
          guard let first = byte(at: pointer), isDecimalDigit(first) else { return nil }
          var ipv4Piece: UInt32?
          while let digitByte = byte(at: pointer), isDecimalDigit(digitByte) {
            let number = UInt32(digitByte - UInt8(ascii: "0"))
            switch ipv4Piece {
            case nil: ipv4Piece = number
            case 0?: return nil
            case let piece?: ipv4Piece = piece * 10 + number
            }
            guard let piece = ipv4Piece, piece <= 255 else { return nil }
            pointer += 1
          }
          pieces[pieceIndex] = pieces[pieceIndex] &* 0x100 &+ UInt16(ipv4Piece ?? 0)
          numbersSeen += 1
          if numbersSeen == 2 || numbersSeen == 4 {
            pieceIndex += 1
          }
        }
        guard numbersSeen == 4 else { return nil }
        break
      } else if byte(at: pointer) == colon {
        pointer += 1
        guard byte(at: pointer) != nil else { return nil }
      } else if byte(at: pointer) != nil {
        return nil
      }
      pieces[pieceIndex] = UInt16(value)
      pieceIndex += 1
    }
    if let compress {
      var swaps = pieceIndex - compress
      pieceIndex = 7
      while pieceIndex != 0, swaps > 0 {
        pieces.swapAt(pieceIndex, compress + swaps - 1)
        pieceIndex -= 1
        swaps -= 1
      }
    } else if pieceIndex != 8 {
      return nil
    }
    return pieces
  }

  private static func serializeIPv6(_ pieces: [UInt16]) -> String {
    // The first longest run of two or more zero pieces is written `::`.
    var compress: Int?
    var longest = 1
    var index = 0
    while index < 8 {
      guard pieces[index] == 0 else {
        index += 1
        continue
      }
      let start = index
      while index < 8, pieces[index] == 0 {
        index += 1
      }
      if index - start > longest {
        longest = index - start
        compress = start
      }
    }
    var output = ""
    var ignoreZero = false
    for pieceIndex in 0..<8 {
      if ignoreZero, pieces[pieceIndex] == 0 {
        continue
      }
      ignoreZero = false
      if compress == pieceIndex {
        output += pieceIndex == 0 ? "::" : ":"
        ignoreZero = true
        continue
      }
      output += String(pieces[pieceIndex], radix: 16)
      if pieceIndex != 7 {
        output += ":"
      }
    }
    return output
  }

  private static func isDecimalDigit(_ byte: UInt8) -> Bool {
    (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte)
  }

  /// The value of an ASCII hexadecimal digit, or `nil` if `byte` isn't one.
  private static func digitValue(_ byte: UInt8) -> UInt64? {
    switch byte {
    case UInt8(ascii: "0")...UInt8(ascii: "9"): return UInt64(byte - UInt8(ascii: "0"))
    case UInt8(ascii: "a")...UInt8(ascii: "f"): return UInt64(byte - UInt8(ascii: "a") + 10)
    case UInt8(ascii: "A")...UInt8(ascii: "F"): return UInt64(byte - UInt8(ascii: "A") + 10)
    default: return nil
    }
  }
}
